-- Importing web pages: who can import, which addresses the database accepts,
-- the limits, the page's title, and keeping the last good version when a
-- refresh fails. Workspace A: Ava (owner), Cal (admin), Dee (agent).
-- Workspace B: Ben (owner).

begin;
select plan(52);

select tests.seed_two_workspaces();

create temporary table ids (name text primary key, id uuid) on commit drop;
grant all on ids to authenticated, service_role;

create function pg_temp.id(p_name text) returns uuid language sql as $$
  select i.id from ids as i where i.name = p_name;
$$;

create function pg_temp.document(p_name text) returns public.documents language sql as $$
  select d from public.documents as d where d.id = pg_temp.id(p_name);
$$;

-- Imports a page as p_user. Remembers the document as p_name and its job as
-- "p_name job".
create function pg_temp.import(p_name text, p_url text, p_user text default 'ava', p_workspace text default 'workspace_a')
returns void language plpgsql as $$
declare
  v_import record;
begin
  perform tests.authenticate_as(tests.id(p_user));
  select * into v_import from public.import_web_page(tests.id(p_workspace), p_url);
  perform tests.clear_authentication();
  insert into ids values (p_name, v_import.document_id), (p_name || ' job', v_import.job_id);
end;
$$;

-- Asks for a refresh and remembers the new job as "p_name job".
create function pg_temp.again(p_name text, p_function text default 'reindex_document')
returns void language plpgsql as $$
declare
  v_job uuid;
begin
  perform tests.authenticate_as(tests.id('ava'));
  execute format('select public.%I($1)', p_function) into v_job using pg_temp.id(p_name);
  perform tests.clear_authentication();
  update ids set id = v_job where name = p_name || ' job';
end;
$$;

-- Runs the page's job the way the service does: one section, a fingerprint
-- made from p_text, and a title. Stops halfway when p_finish is false.
create function pg_temp.fetched(p_name text, p_text text, p_title text, p_finish boolean default true)
returns text language plpgsql as $$
declare
  v_claim record;
  v_begin jsonb;
  v_run uuid;
  v_outcome text;
begin
  perform tests.authenticate_as_service();
  select * into v_claim from public.ingest_claim_job(pg_temp.id(p_name || ' job'));
  v_begin := public.ingest_begin_indexing(
    v_claim.job_id, v_claim.lease_id, encode(extensions.digest(p_text, 'sha256'), 'hex'), null,
    private.current_embedding_model(), 1, null, p_title
  );
  v_outcome := v_begin ->> 'outcome';
  if v_outcome = 'started' and p_finish then
    v_run := (v_begin ->> 'run_id')::uuid;
    perform public.ingest_add_sections(v_claim.job_id, v_claim.lease_id, v_run, jsonb_build_array(
      jsonb_build_object('ordinal', 0, 'heading', '', 'content', p_text, 'token_count', 20)));
    perform public.ingest_save_embeddings(v_claim.job_id, v_claim.lease_id, v_run, jsonb_build_array(
      jsonb_build_object('ordinal', 0, 'embedding', tests.embedding(0)::text)));
    v_outcome := public.ingest_finish_indexing(v_claim.job_id, v_claim.lease_id, v_run);
  end if;
  perform tests.clear_authentication();
  return v_outcome;
end;
$$;

-- Claims the page's job and fails it.
create function pg_temp.fetch_fails(p_name text, p_code text, p_permanent boolean default true)
returns text language plpgsql as $$
declare
  v_claim record;
  v_outcome text;
begin
  perform tests.authenticate_as_service();
  select * into v_claim from public.ingest_claim_job(pg_temp.id(p_name || ' job'));
  v_outcome := public.ingest_fail_job(v_claim.job_id, v_claim.lease_id, p_code, p_permanent);
  perform tests.clear_authentication();
  return v_outcome;
end;
$$;

-- ---------------------------------------------------------------------------
-- Importing
-- ---------------------------------------------------------------------------

select pg_temp.import('returns', 'https://example.com/help/returns?lang=en');

select is(
  (select row(d.status, d.extension, d.content_type, d.source_url, d.size_bytes, d.uploaded_by)::text
   from pg_temp.document('returns') as d),
  row('queued', 'html', 'text/html', 'https://example.com/help/returns?lang=en', null::bigint, tests.id('ava'))::text,
  'an imported page waits for its first download, with its address and no file size'
);
select is(
  (pg_temp.document('returns')).name, 'example.com/help/returns',
  'until its title is known, a page is named after its host and path'
);
select is(
  (select row(j.status, j.document_id, j.workspace_id)::text
   from public.ingestion_jobs as j where j.id = pg_temp.id('returns job')),
  row('queued', pg_temp.id('returns'), tests.id('workspace_a'))::text,
  'and it has a job waiting'
);

select lives_ok(
  $$ select pg_temp.import('by admin', 'http://example.com/', 'cal') $$,
  'admins can import too, over http'
);
select is((pg_temp.document('by admin')).name, 'example.com', 'a site''s front page is named after its host');

select tests.authenticate_as(tests.id('dee'));
select throws_ok(
  $$ select * from public.import_web_page(tests.id('workspace_a'), 'https://example.com/a') $$,
  '42501', 'Only owners and admins can add documents.', 'agents cannot import pages'
);
select tests.authenticate_as(tests.id('ben'));
select throws_ok(
  $$ select * from public.import_web_page(tests.id('workspace_a'), 'https://example.com/a') $$,
  '42501', 'Only owners and admins can add documents.', 'nor can the owner of another workspace'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$ select * from public.import_web_page(tests.id('workspace_a'), 'https://example.com/a') $$,
  '42501', null, 'nor visitors who are not signed in'
);

-- The web app also checks these. The ingest service checks where the
-- address really points, which the database can't know.
select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  format('select * from public.import_web_page(tests.id(%L), %L)', 'workspace_a', t.url),
  'P0001', 'Enter a web address that starts with http:// or https://.', 'refused: ' || t.label
)
from (values
  ('nothing', null),
  ('no scheme', 'example.com/help'),
  ('a script', 'javascript:alert(1)'),
  ('a file', 'file:///etc/passwd'),
  ('no host', 'https:///help'),
  ('a user name and password', 'https://user:secret@example.com/'),
  ('a space', 'https://example.com/a b'),
  ('a line break', E'https://example.com/a\nb'),
  ('letters outside ASCII', 'https://ex' || chr(228) || 'mple.com/'),
  ('over 2,000 characters', 'https://example.com/' || repeat('a', 1981))
) as t (label, url);

select throws_ok(
  $$ select * from public.import_web_page(tests.id('workspace_a'), 'https://example.com/help/returns?lang=en') $$,
  'P0001', 'This page is already in your documents. Use Re-index to fetch it again.',
  'a page is only in a workspace once'
);
select tests.clear_authentication();

select lives_ok(
  $$ select pg_temp.import('ben', 'https://example.com/help/returns?lang=en', 'ben', 'workspace_b') $$,
  'another workspace can import the same page'
);
select lives_ok(
  $$ select pg_temp.import('longest', 'https://example.com/' || repeat('a', 1980), 'cal') $$,
  'an address of exactly 2,000 characters fits'
);

-- ---------------------------------------------------------------------------
-- The service reads the address through its lease
-- ---------------------------------------------------------------------------

select tests.authenticate_as_service();
create temporary table claim on commit drop as
  select * from public.ingest_claim_job(pg_temp.id('ben job'));
select is(
  (select public.ingest_source_url(c.job_id, c.lease_id) from claim as c),
  'https://example.com/help/returns?lang=en',
  'the service gets the address of the page it is working on'
);
select is(
  (select public.ingest_source_url(c.job_id, gen_random_uuid()) from claim as c), null,
  'but not without the right lease'
);
select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$ select public.ingest_source_url(gen_random_uuid(), gen_random_uuid()) $$,
  '42501', null, 'users cannot call it'
);
select tests.clear_authentication();

-- ---------------------------------------------------------------------------
-- The first version
-- ---------------------------------------------------------------------------

select is(pg_temp.fetched('returns', 'Return items within 30 days.', 'Returns'), 'ready', 'a fetched page becomes Ready');
select is(
  (select row(d.name, d.size_bytes, d.section_count, d.content_sha256)::text from pg_temp.document('returns') as d),
  row('Returns', null::bigint, 1, encode(extensions.digest('Return items within 30 days.', 'sha256'), 'hex'))::text,
  'it takes the page''s title and the fingerprint of its text, and still has no size'
);
select tests.authenticate_as(tests.id('ava'));
select is(
  (select u.total_bytes from public.document_usage(tests.id('workspace_a')) as u), 0::bigint,
  'web pages use no file storage'
);
select tests.clear_authentication();

-- ---------------------------------------------------------------------------
-- Refreshing
-- ---------------------------------------------------------------------------

select pg_temp.again('returns');
select is(
  pg_temp.fetched('returns', 'Return items within 60 days.', 'Returns and refunds', false), 'started',
  'Re-index fetches the page again'
);
select is(
  (select row(d.name, d.content_sha256)::text from pg_temp.document('returns') as d),
  row('Returns', encode(extensions.digest('Return items within 30 days.', 'sha256'), 'hex'))::text,
  'the old title and fingerprint stay until the new version is complete'
);

-- The attempt was cut off. The next one runs into a missing page.
update public.ingestion_jobs set status = 'queued', lease_id = null, locked_until = null
where id = pg_temp.id('returns job');
select is(pg_temp.fetch_fails('returns', 'page_not_found'), 'failed', 'a refresh can fail');
select is(
  (select row(d.status, d.error_code, d.refresh_error_code, d.name, d.index_progress_total)::text
   from pg_temp.document('returns') as d),
  row('ready', null::text, 'page_not_found', 'Returns', null::integer)::text,
  'the page stays Ready with its last good version, and says why the refresh failed'
);
select is(
  (select array_agg(c.content) from public.document_chunks as c where c.document_id = pg_temp.id('returns')),
  array['Return items within 30 days.'],
  'only the last good version''s sections are kept'
);
select is(
  (select j.status from public.ingestion_jobs as j where j.id = pg_temp.id('returns job')), 'failed',
  'the job itself is recorded as failed'
);

select ok(
  exists (
    select 1 from realtime.messages as m
    where m.topic = 'workspace:' || tests.id('workspace_a')::text || ':documents'
      and m.payload ->> 'id' = pg_temp.id('returns')::text
      and m.payload ->> 'refresh_error_code' = 'page_not_found'
  ),
  'open browsers hear why a refresh failed'
);
select ok(
  not exists (
    select 1 from realtime.messages as m
    where m.topic like 'workspace:%:documents' and (m.payload ? 'name' or m.payload::text like '%example.com%')
  ),
  'live updates never carry a page''s title or address'
);

select pg_temp.again('returns');
select is(pg_temp.fetched('returns', 'Return items within 90 days.', 'Returns and refunds'), 'ready', 'the next refresh works');
select is(
  (select row(d.name, d.refresh_error_code)::text from pg_temp.document('returns') as d),
  row('Returns and refunds', null::text)::text,
  'which brings the new title and clears the old reason'
);
select is(
  (select array_agg(c.content) from public.document_chunks as c where c.document_id = pg_temp.id('returns')),
  array['Return items within 90 days.'],
  'and replaces the sections'
);

-- A job that keeps crashing is closed by the sweep's housekeeping.
select pg_temp.again('returns');
update public.ingestion_jobs
set status = 'processing', attempts = 3, lease_id = gen_random_uuid(), locked_until = now() - interval '1 minute'
where id = pg_temp.id('returns job');
select is(
  public.ingest_housekeeping() ->> 'exhausted_jobs', '1', 'housekeeping closes a refresh that crashed 3 times'
);
select is(
  (select row(d.status, d.refresh_error_code)::text from pg_temp.document('returns') as d),
  row('ready', 'processing_failed')::text,
  'and the page keeps its last good version then too'
);

-- ---------------------------------------------------------------------------
-- Pages that turn out to be copies
-- ---------------------------------------------------------------------------

select is(
  pg_temp.fetched('by admin', 'Return items within 90 days.', 'Home'), 'duplicate',
  'a page with the same text as another document is a duplicate'
);
select is(
  (select row(d.status, d.error_code, d.duplicate_of)::text from pg_temp.document('by admin') as d),
  row('failed', 'duplicate', pg_temp.id('returns'))::text,
  'its first import fails and points to the original'
);

select is(pg_temp.fetched('longest', 'Shipping takes 3 days.', 'Shipping'), 'ready', 'another page is Ready');
select pg_temp.again('longest');
select is(
  pg_temp.fetched('longest', 'Return items within 90 days.', 'Moved'), 'duplicate',
  'a refreshed page can become a copy as well'
);
select is(
  (select row(d.status, d.refresh_error_code, d.name, d.content_sha256)::text from pg_temp.document('longest') as d),
  row('ready', 'duplicate', 'Shipping', encode(extensions.digest('Shipping takes 3 days.', 'sha256'), 'hex'))::text,
  'and then keeps its own last good version'
);

-- ---------------------------------------------------------------------------
-- Retrying a page that never worked
-- ---------------------------------------------------------------------------

select pg_temp.import('broken', 'https://example.com/broken');
select is(pg_temp.fetch_fails('broken', 'page_unreachable'), 'failed', 'a first import can fail');
select is(
  (select row(d.status, d.error_code, d.refresh_error_code)::text from pg_temp.document('broken') as d),
  row('failed', 'page_unreachable', null::text)::text,
  'with no good version to keep, the page is Failed'
);

create temporary table starts_before on commit drop as
  select count(*) as n from private.upload_starts as u where u.user_id = tests.id('ava');
select lives_ok($$ select pg_temp.again('broken', 'retry_document') $$, 'it can be retried, unlike a file with a problem');
select is(
  (select count(*) from private.upload_starts as u where u.user_id = tests.id('ava')) - (select n from starts_before),
  1::bigint,
  'and the retry counts toward the hourly limit'
);

-- ---------------------------------------------------------------------------
-- Deleting, and the limits
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));
delete from public.documents where id = pg_temp.id('broken');
select tests.clear_authentication();
select is(
  (select count(*) from private.storage_cleanup as c where c.object_path like '%.html'), 0::bigint,
  'deleting a page queues no file for removal, because there is none'
);

insert into private.upload_starts (user_id)
select tests.id('ava') from generate_series(1, 20 - (
  select count(*) from private.upload_starts as u where u.user_id = tests.id('ava')
)::integer);
select throws_ok(
  $$ select pg_temp.import('too many', 'https://example.com/too-many') $$,
  'P0001', 'You can add or re-index 20 documents an hour. Try again later.',
  'imports count toward the 20 uploads an hour'
);
delete from private.upload_starts;

insert into public.documents (workspace_id, name, extension, content_type, source_url, status)
select tests.id('workspace_a'), 'Page ' || n, 'html', 'text/html', 'https://example.com/page/' || n, 'queued'
from generate_series(1, 25 - (
  select count(*) from public.documents as d where d.workspace_id = tests.id('workspace_a')
)::integer) as n;
select throws_ok(
  $$ select pg_temp.import('over the limit', 'https://example.com/one-more') $$,
  'P0001', 'This workspace has reached its limit of 25 documents. Delete one to add another.',
  'and toward the 25-document limit'
);

select * from finish();
rollback;
