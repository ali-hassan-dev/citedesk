-- Sections from the user's side: who can read them, re-indexing and the
-- switch to a new run, the section limits and the monthly indexing budget.
-- Workspace A: Ava (owner), Cal (admin), Dee (agent). Workspace B: Ben (owner).

begin;
select plan(38);

select tests.seed_two_workspaces();

create temporary table ids (name text primary key, id uuid) on commit drop;
grant all on ids to authenticated, service_role;

insert into ids values ('guide', tests.ready_document(tests.id('ava'), tests.id('workspace_a'), $$[
  {"heading": "Shipping", "content": "Standard shipping takes 3 to 5 working days.", "axis": 0},
  {"heading": "Returns", "content": "Unused items can be returned within 30 days.", "axis": 1}
]$$));
insert into ids values ('bayside', tests.ready_document(tests.id('ben'), tests.id('workspace_b')));

-- ---------------------------------------------------------------------------
-- A Ready document
-- ---------------------------------------------------------------------------

select is(
  (select d.section_count from public.documents as d where d.id = (select id from ids where name = 'guide')),
  2,
  'a Ready document shows how many sections it has'
);

select ok(
  (select d.active_run_id is not null
      and d.indexed_model = private.current_embedding_model()
      and d.indexed_at is not null
      and d.index_duration_ms >= 0
      and d.index_progress_done is null
      and d.index_progress_total is null
   from public.documents as d where d.id = (select id from ids where name = 'guide')),
  'it points to its live run and the model that built it, and its progress is cleared'
);

select is(
  (select count(*) from public.indexing_runs as r
   where r.document_id = (select id from ids where name = 'guide') and r.status = 'active'),
  1::bigint,
  'it has exactly one active run'
);

-- ---------------------------------------------------------------------------
-- Who can read sections
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));
select is(
  (select array_agg(c.heading order by c.ordinal) from public.document_chunks as c
   where c.document_id = (select id from ids where name = 'guide')),
  array['Shipping', 'Returns'],
  'members can read their workspace''s sections, in order'
);

select tests.authenticate_as(tests.id('dee'));
select is(
  (select count(*) from public.document_chunks as c where c.workspace_id = tests.id('workspace_a')),
  2::bigint,
  'agents can read them too'
);

select tests.authenticate_as(tests.id('ben'));
select is(
  (select count(*) from public.document_chunks as c where c.workspace_id = tests.id('workspace_a')),
  0::bigint,
  'another workspace sees none of them'
);
select is(
  (select count(*) from public.document_chunks),
  1::bigint,
  'Ben sees only his own workspace''s section'
);

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$ select * from public.indexing_runs $$,
  '42501', null,
  'users can''t read indexing runs'
);
select throws_ok(
  format(
    $$ insert into public.document_chunks (workspace_id, document_id, run_id, ordinal, content, token_count)
       values (%L, %L, (select gen_random_uuid()), 9, 'Planted text', 5) $$,
    tests.id('workspace_a'), (select id from ids where name = 'guide')
  ),
  '42501', null,
  'users can''t add sections'
);
select throws_ok(
  $$ update public.document_chunks set content = 'Changed' $$,
  '42501', null,
  'users can''t change sections'
);
select throws_ok(
  $$ delete from public.document_chunks $$,
  '42501', null,
  'users can''t delete sections directly'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$ select * from public.document_chunks $$,
  '42501', null,
  'visitors who are not logged in can''t read sections'
);
select tests.clear_authentication();

-- ---------------------------------------------------------------------------
-- Re-indexing
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('dee'));
select throws_ok(
  format($$ select public.reindex_document(%L) $$, (select id from ids where name = 'guide')),
  'P0001', 'Document not found.',
  'agents can''t re-index'
);

select tests.authenticate_as(tests.id('ben'));
select throws_ok(
  format($$ select public.reindex_document(%L) $$, (select id from ids where name = 'guide')),
  'P0001', 'Document not found.',
  'owners of another workspace can''t re-index'
);
select tests.clear_authentication();

insert into ids values ('queued_job', tests.upload_and_queue(tests.id('ava'), tests.id('workspace_a')));
insert into ids
select 'queued_doc', j.document_id from public.ingestion_jobs as j where j.id = (select id from ids where name = 'queued_job');

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  format($$ select public.reindex_document(%L) $$, (select id from ids where name = 'queued_doc')),
  'P0001', 'Only Ready documents can be indexed again.',
  'only Ready documents can be re-indexed'
);

insert into ids values ('reindex_job', public.reindex_document((select id from ids where name = 'guide')));

select is(
  (select d.status from public.documents as d where d.id = (select id from ids where name = 'guide')),
  'queued',
  'an owner can re-index, and the document is queued again'
);
select is(
  (select count(*) from public.document_chunks as c where c.document_id = (select id from ids where name = 'guide')),
  2::bigint,
  'its current sections stay readable while it waits'
);

select tests.clear_authentication();
select is(
  tests.index_job((select id from ids where name = 'reindex_job'), repeat('b', 64), $$[
    {"heading": "Shipping", "content": "Standard shipping takes 2 to 4 working days.", "axis": 0},
    {"heading": "Returns", "content": "Unused items can be returned within 60 days.", "axis": 1},
    {"heading": "Repairs", "content": "We repair small tears for free.", "axis": 2}
  ]$$),
  'ready',
  'the new run is built and finished'
);
select is(
  (select d.section_count from public.documents as d where d.id = (select id from ids where name = 'guide')),
  3,
  'the document switches to the new sections'
);
select is(
  (select array_agg(c.content order by c.ordinal) from public.document_chunks as c
   where c.document_id = (select id from ids where name = 'guide')),
  array[
    'Standard shipping takes 2 to 4 working days.',
    'Unused items can be returned within 60 days.',
    'We repair small tears for free.'
  ],
  'only the new sections are left'
);
select is(
  (select count(*) from public.indexing_runs as r where r.document_id = (select id from ids where name = 'guide')),
  1::bigint,
  'the old run is deleted in the same step'
);

-- Re-indexing counts towards the hourly upload limit.
insert into private.upload_starts (user_id)
select tests.id('cal') from generate_series(1, 20);
select tests.authenticate_as(tests.id('cal'));
select throws_ok(
  format($$ select public.reindex_document(%L) $$, (select id from ids where name = 'guide')),
  'P0001', 'You can upload or re-index 20 files an hour. Try again later.',
  're-indexing counts towards the hourly upload limit'
);
select tests.clear_authentication();

-- ---------------------------------------------------------------------------
-- Section limits
-- ---------------------------------------------------------------------------

-- One document may have at most 800 sections.
insert into ids values ('big_job', tests.upload_and_queue(tests.id('ava'), tests.id('workspace_a')));
select tests.authenticate_as_service();
select is(
  (select public.ingest_begin_indexing(
     c.job_id, c.lease_id, repeat('c', 64), 1000, private.current_embedding_model(), 801, null
   ) ->> 'error_code'
   from public.ingest_claim_job((select id from ids where name = 'big_job')) as c),
  'too_large',
  'a document with more than 800 sections is refused before any work'
);
select tests.clear_authentication();
select is(
  (select d.status || ':' || d.error_code from public.documents as d
   join public.ingestion_jobs as j on j.document_id = d.id
   where j.id = (select id from ids where name = 'big_job')),
  'failed:too_large',
  'and it fails as too large'
);

-- A workspace may have 2,000 sections on the free plan.
update public.documents set section_count = 1999 where id = (select id from ids where name = 'guide');
insert into ids values ('full_job', tests.upload_and_queue(tests.id('ava'), tests.id('workspace_a')));
select is(
  tests.index_job((select id from ids where name = 'full_job'), repeat('d', 64), $$[
    {"content": "First new section about tents.", "axis": 3},
    {"content": "Second new section about stoves.", "axis": 4}
  ]$$),
  'section_limit',
  'a document that would take the workspace over its section limit fails'
);
select is(
  tests.index_job(
    (select id from ids where name = 'queued_job'),
    repeat('e', 64),
    '[{"content": "One more section about stoves.", "axis": 4}]'
  ),
  'ready',
  'one that fits in the room left is indexed'
);

update public.documents set section_count = 1999 where id = (select id from ids where name = 'guide');
select throws_ok(
  $$ select tests.start_upload(tests.id('ava'), tests.id('workspace_a')) $$,
  'P0001', 'This workspace has reached its limit of 2000 sections. Delete a document to make room.',
  'a full workspace can''t start new uploads'
);

select tests.authenticate_as(tests.id('ava'));
select is(
  (select u.section_count || ' of ' || u.max_sections from public.document_usage(tests.id('workspace_a')) as u),
  '2000 of 2000',
  'the usage meter counts sections in live runs against the plan''s limit'
);
select tests.clear_authentication();
update public.documents set section_count = 3 where id = (select id from ids where name = 'guide');

-- ---------------------------------------------------------------------------
-- The indexing budget for the last 30 days
-- ---------------------------------------------------------------------------

-- A local database may already have CPU time recorded, so start from none.
-- The test's transaction is rolled back at the end.
delete from private.indexing_cpu_days;

select tests.authenticate_as_service();
select public.ingest_record_cpu((select id from ids where name = 'reindex_job'), 1500);
select public.ingest_record_cpu((select id from ids where name = 'reindex_job'), 500);
select public.ingest_record_cpu((select id from ids where name = 'reindex_job'), 0);
select tests.clear_authentication();

select is(
  (select r.cpu_ms from public.indexing_runs as r
   where r.document_id = (select id from ids where name = 'guide')),
  2000::bigint,
  'CPU time is added to the job''s run'
);
select results_eq(
  'select day, cpu_ms from private.indexing_cpu_days',
  $$ values ((now() at time zone 'utc')::date, 2000::bigint) $$,
  'and to today''s total'
);

-- Half the budget late in one month and half early in the next must count
-- together, because Vercel counts the last 30 days, not the calendar month.
insert into private.indexing_cpu_days (day, cpu_ms)
values ((now() at time zone 'utc')::date - 31, private.indexing_cpu_budget_ms());
select is(
  private.indexing_cpu_used_ms(), 2000::bigint,
  'a day more than 30 days ago no longer counts'
);
select lives_ok(
  $$ select private.assert_indexing_budget() $$,
  'so it doesn''t stop uploads'
);

insert into private.indexing_cpu_days (day, cpu_ms)
values ((now() at time zone 'utc')::date - 30, private.indexing_cpu_budget_ms() - 2001);
select lives_ok(
  $$ select private.assert_indexing_budget() $$,
  'one millisecond under the budget still works'
);
update private.indexing_cpu_days set cpu_ms = cpu_ms + 1 where day = (now() at time zone 'utc')::date - 30;

select throws_ok(
  $$ select tests.start_upload(tests.id('ava'), tests.id('workspace_a')) $$,
  'P0001', 'The demo has used its indexing budget for the last 30 days. Room opens up as older days drop out.',
  'with the 30-day budget used up, uploads stop'
);

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  format($$ select public.reindex_document(%L) $$, (select id from ids where name = 'guide')),
  'P0001', 'The demo has used its indexing budget for the last 30 days. Room opens up as older days drop out.',
  'and so does re-indexing'
);
select is(
  (select count(*) from public.search_chunks(tests.id('workspace_a'), null, 'shipping')),
  1::bigint,
  'search keeps working'
);
select tests.clear_authentication();

-- ---------------------------------------------------------------------------
-- Deleting a document
-- ---------------------------------------------------------------------------

delete from public.documents where id = (select id from ids where name = 'guide');

select is(
  (select count(*) from public.document_chunks as c where c.workspace_id = tests.id('workspace_a')),
  1::bigint,
  'deleting a document deletes its sections'
);
select is(
  (select count(*) from public.indexing_runs as r where r.workspace_id = tests.id('workspace_a')),
  1::bigint,
  'and its runs'
);

select * from finish();
rollback;
