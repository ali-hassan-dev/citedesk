-- The ingest service's side: claiming jobs with leases, finishing and
-- failing them, retries with back-off, duplicates, housekeeping, the storage
-- cleanup outbox, the Cron safety net and the SQL request signer.
-- Finishing a job means indexing it (see 080-sections for the details);
-- tests.finish_claim() runs those steps the way the service does.

begin;
select plan(43);

select tests.seed_two_workspaces();

create temporary table ids (name text primary key, id uuid) on commit drop;
create temporary table claims (name text primary key, job_id uuid, lease_id uuid, attempt integer) on commit drop;
grant all on ids, claims to authenticated, service_role;

insert into ids values ('job_1', tests.upload_and_queue(tests.id('ava'), tests.id('workspace_a')));

-- ---------------------------------------------------------------------------
-- Only the service may call the ingest functions
-- ---------------------------------------------------------------------------

select is_empty(
  $$ select p.proname from pg_catalog.pg_proc as p
     join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'ingest\_%'
       and (has_function_privilege('authenticated', p.oid, 'execute')
         or has_function_privilege('anon', p.oid, 'execute')) $$,
  'no ingest_* function can be executed by signed-in users or visitors'
);

select is_empty(
  $$ select p.proname from pg_catalog.pg_proc as p
     join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'ingest\_%'
       and (p.prosecdef or not has_function_privilege('service_role', p.oid, 'execute')) $$,
  'every ingest_* function runs with the caller''s rights and is executable by the service_role'
);

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  format($$ select * from public.ingest_claim_job(%L) $$, (select id from ids where name = 'job_1')),
  '42501', null,
  'signed-in users cannot claim jobs'
);
select throws_ok(
  $$ select public.ingest_housekeeping() $$,
  '42501', null,
  'signed-in users cannot run housekeeping'
);

-- ---------------------------------------------------------------------------
-- The doorbell claim and leases
-- ---------------------------------------------------------------------------

select tests.authenticate_as_service();
insert into claims
select 'first', c.job_id, c.lease_id, c.attempt from public.ingest_claim_job((select id from ids where name = 'job_1')) as c;

select is((select attempt from claims where name = 'first'), 1, 'the doorbell claims the job as attempt 1');

select is(
  (select d.status from public.documents as d
   join public.ingestion_jobs as j on j.document_id = d.id
   where j.id = (select id from ids where name = 'job_1')),
  'processing',
  'claiming moves the document to "processing"'
);

select is(
  (select count(*)::integer from public.ingest_claim_job((select id from ids where name = 'job_1'))),
  0,
  'a second doorbell for the same job claims nothing'
);

select is(
  public.ingest_begin_indexing(
    (select job_id from claims where name = 'first'), gen_random_uuid(), repeat('a', 64), 1000,
    private.current_embedding_model(), 1, null
  ) ->> 'outcome',
  'stale',
  'indexing with the wrong lease does nothing'
);

select is(
  tests.finish_claim((select job_id from claims where name = 'first'), (select lease_id from claims where name = 'first'), repeat('a', 64)),
  'ready',
  'indexing with the right lease marks the document ready'
);

select is(
  (select d.status || ' ' || d.content_sha256 from public.documents as d
   join public.ingestion_jobs as j on j.document_id = d.id
   where j.id = (select job_id from claims where name = 'first')),
  'ready ' || repeat('a', 64),
  'the document stores its SHA-256 hash'
);

select is(
  (select j.status || ' ' || coalesce(j.lease_id::text, 'no lease') from public.ingestion_jobs as j
   where j.id = (select job_id from claims where name = 'first')),
  'succeeded no lease',
  'the job is finished and its lease released'
);

-- ---------------------------------------------------------------------------
-- Duplicates
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
insert into ids values ('job_dup', tests.upload_and_queue(tests.id('cal'), tests.id('workspace_a')));

select tests.authenticate_as_service();
insert into claims
select 'dup', c.job_id, c.lease_id, c.attempt from public.ingest_claim_job((select id from ids where name = 'job_dup')) as c;

select is(
  tests.finish_claim((select job_id from claims where name = 'dup'), (select lease_id from claims where name = 'dup'), repeat('a', 64)),
  'duplicate',
  'the same file twice in one workspace is reported as a duplicate'
);

select is(
  (select d.status || ' ' || d.error_code || ' ' || (d.duplicate_of is not null)::text
   from public.documents as d
   join public.ingestion_jobs as j on j.document_id = d.id
   where j.id = (select id from ids where name = 'job_dup')),
  'failed duplicate true',
  'the duplicate fails and points to the original'
);

select tests.clear_authentication();
insert into ids values ('job_other_ws', tests.upload_and_queue(tests.id('ben'), tests.id('workspace_b')));
select tests.authenticate_as_service();
insert into claims
select 'other_ws', c.job_id, c.lease_id, c.attempt from public.ingest_claim_job((select id from ids where name = 'job_other_ws')) as c;

select is(
  tests.finish_claim((select job_id from claims where name = 'other_ws'), (select lease_id from claims where name = 'other_ws'), repeat('a', 64)),
  'ready',
  'the same file in a different workspace is not a duplicate'
);

-- ---------------------------------------------------------------------------
-- Temporary errors: retry after 1 minute, then 5, then give up
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
insert into ids values ('job_retry', tests.upload_and_queue(tests.id('ava'), tests.id('workspace_a')));
select tests.authenticate_as_service();
insert into claims
select 'retry_1', c.job_id, c.lease_id, c.attempt from public.ingest_claim_job((select id from ids where name = 'job_retry')) as c;

select is(
  public.ingest_fail_job((select job_id from claims where name = 'retry_1'), (select lease_id from claims where name = 'retry_1'), 'storage_unavailable', false),
  'retry_scheduled',
  'a temporary error schedules a retry'
);

select is(
  (select j.run_after - now() from public.ingestion_jobs as j where j.id = (select id from ids where name = 'job_retry')),
  interval '1 minute',
  'the first retry waits 1 minute'
);

select is(
  (select d.status from public.documents as d join public.ingestion_jobs as j on j.document_id = d.id
   where j.id = (select id from ids where name = 'job_retry')),
  'queued',
  'the document goes back to "queued" while it waits'
);

select is(
  (select count(*)::integer from public.ingest_claim_due_jobs(10) as c where c.job_id = (select id from ids where name = 'job_retry')),
  0,
  'the sweep does not claim a job before its wait is over'
);

select tests.clear_authentication();
update public.ingestion_jobs set run_after = now() - interval '1 second' where id = (select id from ids where name = 'job_retry');
select tests.authenticate_as_service();
insert into claims
select 'retry_2', c.job_id, c.lease_id, c.attempt from public.ingest_claim_due_jobs(10) as c
where c.job_id = (select id from ids where name = 'job_retry');

select is((select attempt from claims where name = 'retry_2'), 2, 'the sweep claims it again as attempt 2');

select public.ingest_fail_job((select job_id from claims where name = 'retry_2'), (select lease_id from claims where name = 'retry_2'), 'storage_unavailable', false);
select is(
  (select j.run_after - now() from public.ingestion_jobs as j where j.id = (select id from ids where name = 'job_retry')),
  interval '5 minutes',
  'the second retry waits 5 minutes'
);

select tests.clear_authentication();
update public.ingestion_jobs set run_after = now() - interval '1 second' where id = (select id from ids where name = 'job_retry');
select tests.authenticate_as_service();
insert into claims
select 'retry_3', c.job_id, c.lease_id, c.attempt from public.ingest_claim_due_jobs(10) as c
where c.job_id = (select id from ids where name = 'job_retry');

select is(
  public.ingest_fail_job((select job_id from claims where name = 'retry_3'), (select lease_id from claims where name = 'retry_3'), 'storage_unavailable', false),
  'failed',
  'after the third attempt the job fails'
);

select is(
  (select d.status || ' ' || d.error_code from public.documents as d join public.ingestion_jobs as j on j.document_id = d.id
   where j.id = (select id from ids where name = 'job_retry')),
  'failed processing_failed',
  'the document fails with processing_failed, which can be retried'
);

-- ---------------------------------------------------------------------------
-- Permanent errors fail at once
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
insert into ids values ('job_bad', tests.upload_and_queue(tests.id('ava'), tests.id('workspace_a')));
select tests.authenticate_as_service();
insert into claims
select 'bad', c.job_id, c.lease_id, c.attempt from public.ingest_claim_job((select id from ids where name = 'job_bad')) as c;

select throws_ok(
  format($$ select public.ingest_fail_job(%L, %L, 'made_up_code', true) $$,
         (select job_id from claims where name = 'bad'), (select lease_id from claims where name = 'bad')),
  '22023', null,
  'permanent errors must use a known code'
);

select is(
  public.ingest_fail_job((select job_id from claims where name = 'bad'), (select lease_id from claims where name = 'bad'), 'wrong_type', true),
  'failed',
  'a permanent error fails the job on the first attempt'
);

select is(
  (select d.status || ' ' || d.error_code || ' ' || j.attempts from public.documents as d
   join public.ingestion_jobs as j on j.document_id = d.id
   where j.id = (select id from ids where name = 'job_bad')),
  'failed wrong_type 1',
  'the document shows the reason and is not retried'
);

-- ---------------------------------------------------------------------------
-- Expired leases
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
insert into ids values ('job_slow', tests.upload_and_queue(tests.id('ava'), tests.id('workspace_a')));
select tests.authenticate_as_service();
insert into claims
select 'slow_1', c.job_id, c.lease_id, c.attempt from public.ingest_claim_job((select id from ids where name = 'job_slow')) as c;

select tests.clear_authentication();
update public.ingestion_jobs set locked_until = now() - interval '1 second' where id = (select id from ids where name = 'job_slow');
select tests.authenticate_as_service();
insert into claims
select 'slow_2', c.job_id, c.lease_id, c.attempt from public.ingest_claim_due_jobs(10) as c
where c.job_id = (select id from ids where name = 'job_slow');

select is((select attempt from claims where name = 'slow_2'), 2, 'an expired lease is claimed again by the sweep');

select is(
  tests.finish_claim((select job_id from claims where name = 'slow_1'), (select lease_id from claims where name = 'slow_1'), repeat('b', 64)),
  'stale',
  'the cut-off attempt can no longer finish the job'
);

select is(
  tests.finish_claim((select job_id from claims where name = 'slow_2'), (select lease_id from claims where name = 'slow_2'), repeat('b', 64)),
  'ready',
  'the newer attempt finishes it'
);

-- ---------------------------------------------------------------------------
-- Deleted while processing
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
insert into ids values ('job_gone', tests.upload_and_queue(tests.id('ava'), tests.id('workspace_a')));
select tests.authenticate_as_service();
insert into claims
select 'gone', c.job_id, c.lease_id, c.attempt from public.ingest_claim_job((select id from ids where name = 'job_gone')) as c;

select tests.clear_authentication();
delete from public.documents as d using public.ingestion_jobs as j
where j.document_id = d.id and j.id = (select id from ids where name = 'job_gone');
select tests.authenticate_as_service();

select is(
  tests.finish_claim((select job_id from claims where name = 'gone'), (select lease_id from claims where name = 'gone'), repeat('c', 64)),
  'stale',
  'a document deleted during processing is treated as finished'
);

-- ---------------------------------------------------------------------------
-- Housekeeping
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
insert into ids values ('stuck_upload', tests.start_upload(tests.id('ava'), tests.id('workspace_a'), 'Never finished.pdf'));
update public.documents set created_at = now() - interval '3 hours' where id = (select id from ids where name = 'stuck_upload');

insert into ids values ('job_exhausted', tests.upload_and_queue(tests.id('ava'), tests.id('workspace_a')));
update public.ingestion_jobs
set status = 'processing', attempts = 3, lease_id = gen_random_uuid(), locked_until = now() - interval '1 second'
where id = (select id from ids where name = 'job_exhausted');

select tests.authenticate_as_service();
select is(
  public.ingest_housekeeping(),
  '{"exhausted_jobs": 1, "expired_uploads": 1}'::jsonb,
  'housekeeping expires one stuck upload and one exhausted job'
);

select is(
  (select d.status || ' ' || d.error_code from public.documents as d where d.id = (select id from ids where name = 'stuck_upload')),
  'failed upload_expired',
  'an upload unfinished after 2 hours fails with upload_expired'
);

select is(
  (select d.status || ' ' || d.error_code from public.documents as d
   join public.ingestion_jobs as j on j.document_id = d.id
   where j.id = (select id from ids where name = 'job_exhausted')),
  'failed processing_failed',
  'a job cut off on its third attempt fails with processing_failed'
);

-- ---------------------------------------------------------------------------
-- The storage cleanup outbox
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
delete from private.storage_cleanup;
delete from public.workspaces where id = tests.id('workspace_a');

select ok(
  (select count(*) from private.storage_cleanup where object_path like tests.id('workspace_a')::text || '/%') >= 6,
  'deleting a workspace queues every one of its files for removal'
);

select tests.authenticate_as_service();
select is(
  (select count(*)::integer from public.ingest_take_cleanup_batch(1000)),
  (select count(*)::integer from private.storage_cleanup),
  'the service receives the paths to delete'
);

select ok(
  public.ingest_finish_cleanup(array(select c.id from public.ingest_take_cleanup_batch(1000) as c)) >= 7,
  'finished paths are removed from the outbox'
);

select tests.clear_authentication();
select is((select count(*)::integer from private.storage_cleanup), 0, 'the outbox is empty afterwards');

-- ---------------------------------------------------------------------------
-- The Cron safety net
-- ---------------------------------------------------------------------------

delete from public.documents;
delete from private.storage_cleanup;
-- Start from an empty Vault (local setup stores real values; this transaction is rolled back).
delete from vault.secrets where name in ('ingest_service_url', 'ingest_signing_secret');
select is(private.ring_ingest_if_due(), null, 'when nothing is due, the sweep is not called');

insert into ids values ('job_due', tests.upload_and_queue(tests.id('ben'), tests.id('workspace_b')));
select is(private.ring_ingest_if_due(), null, 'without the Vault secrets, nothing is sent');

select vault.create_secret('http://ingest.example.test', 'ingest_service_url');
select vault.create_secret('whsec_Y2l0ZWRlc2sgcGd0YXAgcmluZyB0ZXN0Li4uLi4uLi4=', 'ingest_signing_secret');

select isnt(private.ring_ingest_if_due(), null, 'with work due and the secrets set, the sweep is called');

select ok(
  (select r.url = 'http://ingest.example.test/v1/sweep'
     and r.headers ? 'webhook-signature'
     and r.headers::text not like '%whsec_%'
   from net.http_request_queue as r order by r.id desc limit 1),
  'the request carries only signature headers, never the secret'
);

-- ---------------------------------------------------------------------------
-- The SQL signer agrees with the shared test vectors
-- (tests/fixtures/signing-vectors.json; a Vitest test keeps this copy in sync)
-- ---------------------------------------------------------------------------

select is(
  private.standard_webhook_headers(v ->> 'msg_id', (v ->> 'timestamp')::bigint, v ->> 'body', v ->> 'secret') ->> 'webhook-signature',
  v ->> 'signature',
  'SQL signature matches vector: ' || (v ->> 'name')
)
from jsonb_array_elements(
$vectors$
{
  "comment": "Standard Webhooks test vectors. Test-only secrets. Checked by Vitest, pytest and pgTAP so all three signers agree.",
  "vectors": [
    {
      "name": "doorbell for one job",
      "secret": "whsec_Y2l0ZWRlc2sgdGVzdCB2ZWN0b3Igb25lLi4uLi4uLi4=",
      "msg_id": "msg_test_0001",
      "timestamp": 1765800000,
      "body": "{\"job_id\":\"3f1c1a52-6a0e-4c56-9c62-2c9d0d6b1a01\"}",
      "signature": "v1,KxK60OCM9rGzUbXqJEGm4lFeIjWm/LlWN2gysq2SrjU="
    },
    {
      "name": "sweep with an empty JSON object",
      "secret": "whsec_Y2l0ZWRlc2sgdGVzdCB2ZWN0b3IgdHdvLi4uLi4uLi4=",
      "msg_id": "msg_sweep_test0002",
      "timestamp": 1765800060,
      "body": "{}",
      "signature": "v1,0kHgIr5bpDm6YSTr5NkzRNtH/GXa3Hbx6R5fwl513lQ="
    },
    {
      "name": "body with non-ASCII text",
      "secret": "whsec_Y2l0ZWRlc2sgdGVzdCB2ZWN0b3IgdGhyZWUuLi4uLi4=",
      "msg_id": "msg_test_0003",
      "timestamp": 1765800120,
      "body": "{\"note\":\"مرحبا été 👋\"}",
      "signature": "v1,voUCOPhp5E+HDWn1WnhkEiKLNhbFrR9WXLkFk2esgLc="
    }
  ]
}
$vectors$::jsonb -> 'vectors'
) as v;

select * from finish();
rollback;
