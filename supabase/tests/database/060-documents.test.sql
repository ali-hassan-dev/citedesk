-- Documents from the user's side: who can start uploads, see and delete
-- documents, the quotas, the storage upload rule and live status privacy.
-- Workspace A: Ava (owner), Cal (admin), Dee (agent). Workspace B: Ben (owner).

begin;
select plan(43);

select tests.seed_two_workspaces();

create temporary table ids (name text primary key, id uuid) on commit drop;
grant all on ids to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Starting an upload
-- ---------------------------------------------------------------------------

insert into ids values ('ava_doc', tests.start_upload(tests.id('ava'), tests.id('workspace_a')));

select ok(
  (select d.storage_path = tests.id('workspace_a')::text || '/' || d.id::text || '.pdf'
   from public.documents as d where d.id = (select id from ids where name = 'ava_doc')),
  'the storage path is {workspace_id}/{document_id}.{ext}, never the file name'
);

select is(
  (select d.status from public.documents as d where d.id = (select id from ids where name = 'ava_doc')),
  'uploading',
  'a new document starts as "uploading"'
);

insert into ids values ('cal_doc', tests.start_upload(tests.id('cal'), tests.id('workspace_a'), 'Guía de envíos 📦.md', 'md', 500));

select is(
  (select d.name from public.documents as d where d.id = (select id from ids where name = 'cal_doc')),
  'Guía de envíos 📦.md',
  'admins can upload too, and any file name is kept for display'
);

select tests.authenticate_as(tests.id('dee'));
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_a'), 'a.pdf', 'pdf', 'application/pdf', 10) $$,
  '42501', 'Only owners and admins can upload documents.',
  'agents cannot upload'
);

select tests.authenticate_as(tests.id('ben'));
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_a'), 'a.pdf', 'pdf', 'application/pdf', 10) $$,
  '42501', 'Only owners and admins can upload documents.',
  'an owner of another workspace cannot upload into this one'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_a'), 'a.pdf', 'pdf', 'application/pdf', 10) $$,
  '42501', null,
  'visitors who are not logged in cannot start uploads'
);

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_a'), 'a.pdf', 'pdf', 'application/pdf', 0) $$,
  'P0001', 'This file is empty.',
  'empty files are refused'
);
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_a'), 'a.pdf', 'pdf', 'application/pdf', 10485761) $$,
  'P0001', 'Files can be at most 10 MB.',
  'files over 10 MB are refused'
);
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_a'), 'a.exe', 'exe', 'application/pdf', 10) $$,
  '23514', null,
  'only pdf, md and txt files are accepted'
);
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_a'), 'a.pdf', 'pdf', 'text/plain', 10) $$,
  '23514', null,
  'the content type must match the extension'
);

-- ---------------------------------------------------------------------------
-- Reading, changing and deleting
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('dee'));
select is((select count(*)::integer from public.documents), 2, 'agents can see their workspace''s documents');

select tests.authenticate_as(tests.id('ben'));
select is((select count(*)::integer from public.documents), 0, 'another workspace''s documents are invisible');

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$ update public.documents set status = 'ready' $$,
  '42501', null,
  'users cannot change a document''s status'
);
select throws_ok(
  $$ insert into public.documents (workspace_id, name, extension, content_type, size_bytes)
     values (tests.id('workspace_a'), 'x.txt', 'txt', 'text/plain', 1) $$,
  '42501', null,
  'users cannot insert documents directly, only through start_document_upload'
);
select throws_ok(
  $$ select * from public.ingestion_jobs $$,
  '42501', null,
  'users cannot read the jobs table'
);

select tests.authenticate_as(tests.id('dee'));
select is(
  tests.rows_changed($$ delete from public.documents where id = (select id from ids where name = 'cal_doc') $$),
  0::bigint,
  'agents cannot delete documents'
);

select tests.authenticate_as(tests.id('ben'));
select is(
  tests.rows_changed($$ delete from public.documents where id = (select id from ids where name = 'cal_doc') $$),
  0::bigint,
  'another workspace''s owner cannot delete documents'
);

select tests.authenticate_as(tests.id('cal'));
select is(
  tests.rows_changed($$ delete from public.documents where id = (select id from ids where name = 'cal_doc') $$),
  1::bigint,
  'admins can delete documents'
);

select tests.clear_authentication();
select is(
  (select count(*)::integer from private.storage_cleanup
   where object_path like tests.id('workspace_a')::text || '/%.md'),
  1,
  'deleting a document queues its file for removal from Storage'
);

-- ---------------------------------------------------------------------------
-- The storage upload rule
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));
select lives_ok(
  format(
    $$ insert into storage.objects (bucket_id, name) values ('documents', %L) $$,
    (select d.storage_path from public.documents as d where d.id = (select id from ids where name = 'ava_doc'))
  ),
  'owners can upload a file to the path of their pending document'
);
select throws_ok(
  format($$ insert into storage.objects (bucket_id, name) values ('documents', %L) $$,
         tests.id('workspace_a')::text || '/made-up.pdf'),
  '42501', null,
  'uploading to any other path is refused'
);

insert into ids values ('ava_doc_2', tests.start_upload(tests.id('ava'), tests.id('workspace_a'), 'FAQ.txt', 'txt', 100));

select tests.authenticate_as(tests.id('dee'));
select throws_ok(
  format($$ insert into storage.objects (bucket_id, name) values ('documents', %L) $$,
         (select d.storage_path from public.documents as d where d.id = (select id from ids where name = 'ava_doc_2'))),
  '42501', null,
  'agents cannot upload files'
);

select tests.authenticate_as(tests.id('ben'));
select throws_ok(
  format($$ insert into storage.objects (bucket_id, name) values ('documents', %L) $$,
         (select d.storage_path from public.documents as d where d.id = (select id from ids where name = 'ava_doc_2'))),
  '42501', null,
  'another workspace cannot upload into this one''s paths'
);

-- ---------------------------------------------------------------------------
-- Queueing a finished upload
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  format($$ select public.queue_document(%L) $$, (select id from ids where name = 'ava_doc_2')),
  'P0001', 'The upload has not arrived yet. Try again.',
  'a document cannot be queued before its file arrives'
);

select tests.clear_authentication();
select tests.store_fake_file(
  (select d.storage_path from public.documents as d where d.id = (select id from ids where name = 'ava_doc_2')), 4321
);

select tests.authenticate_as(tests.id('dee'));
select throws_ok(
  format($$ select public.queue_document(%L) $$, (select id from ids where name = 'ava_doc_2')),
  'P0001', 'Document not found.',
  'agents cannot queue documents'
);

select tests.authenticate_as(tests.id('ava'));
select isnt(
  public.queue_document((select id from ids where name = 'ava_doc_2')),
  null,
  'queueing a finished upload returns a job id'
);

select tests.clear_authentication();
select is(
  (select d.status || ' ' || d.size_bytes from public.documents as d where d.id = (select id from ids where name = 'ava_doc_2')),
  'queued 4321',
  'the document is queued with the real size from Storage, not the size the browser sent'
);

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  format($$ select public.queue_document(%L) $$, (select id from ids where name = 'ava_doc_2')),
  'P0001', 'This document has already been queued.',
  'a document is queued only once'
);

-- ---------------------------------------------------------------------------
-- Retry
-- ---------------------------------------------------------------------------

select throws_ok(
  format($$ select public.retry_document(%L) $$, (select id from ids where name = 'ava_doc_2')),
  'P0001', 'Only documents that failed processing can be retried.',
  'only failed documents can be retried'
);

select tests.clear_authentication();
update public.ingestion_jobs set status = 'failed', finished_at = now()
where document_id = (select id from ids where name = 'ava_doc_2');
update public.documents set status = 'failed', error_code = 'processing_failed'
where id = (select id from ids where name = 'ava_doc_2');

select tests.authenticate_as(tests.id('dee'));
select throws_ok(
  format($$ select public.retry_document(%L) $$, (select id from ids where name = 'ava_doc_2')),
  'P0001', 'Document not found.',
  'agents cannot retry'
);

select tests.authenticate_as(tests.id('ava'));
select isnt(public.retry_document((select id from ids where name = 'ava_doc_2')), null, 'owners can retry a processing failure');

select tests.clear_authentication();
select is(
  (select count(*)::integer from public.ingestion_jobs as j
   where j.document_id = (select id from ids where name = 'ava_doc_2') and j.status = 'queued'),
  1,
  'a retry creates a new queued job'
);

-- ---------------------------------------------------------------------------
-- Live status: only members can receive a workspace's updates
-- ---------------------------------------------------------------------------

select ok(
  exists (
    select 1 from realtime.messages as m
    where m.topic = 'workspace:' || tests.id('workspace_a')::text || ':documents'
      and m.event = 'document_status'
      and m.payload ->> 'status' = 'queued'
  ),
  'status changes are broadcast to the workspace''s private topic'
);

select ok(
  not exists (
    select 1 from realtime.messages as m
    where m.topic like 'workspace:%:documents' and m.payload ? 'name'
  ),
  'broadcasts carry only the status fields, not document names'
);

select tests.authenticate_as(tests.id('dee'));
select set_config('realtime.topic', 'workspace:' || tests.id('workspace_a')::text || ':documents', true);
select ok(
  (select count(*) from realtime.messages
   where topic = 'workspace:' || tests.id('workspace_a')::text || ':documents') > 0,
  'members can receive their workspace''s document updates'
);

select tests.authenticate_as(tests.id('ben'));
select set_config('realtime.topic', 'workspace:' || tests.id('workspace_a')::text || ':documents', true);
select is(
  (select count(*)::integer from realtime.messages
   where topic = 'workspace:' || tests.id('workspace_a')::text || ':documents'),
  0,
  'a member of workspace B cannot read workspace A''s topic'
);

-- ---------------------------------------------------------------------------
-- Quotas
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
insert into public.documents (workspace_id, name, extension, content_type, size_bytes)
select tests.id('workspace_b'), 'Doc ' || g, 'txt', 'text/plain', 1 from generate_series(1, 25) as g;

select tests.authenticate_as(tests.id('ben'));
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_b'), 'a.pdf', 'pdf', 'application/pdf', 10) $$,
  'P0001', 'This workspace has reached its limit of 25 documents. Delete one to add another.',
  'a free workspace holds at most 25 documents'
);

select tests.clear_authentication();
delete from public.documents where workspace_id = tests.id('workspace_b');
insert into public.documents (workspace_id, name, extension, content_type, size_bytes)
select tests.id('workspace_b'), 'Big ' || g, 'pdf', 'application/pdf', 10485760 from generate_series(1, 5) as g;

select tests.authenticate_as(tests.id('ben'));
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_b'), 'a.pdf', 'pdf', 'application/pdf', 10) $$,
  'P0001', 'This workspace has reached its storage limit of 50 MB.',
  'a free workspace holds at most 50 MB'
);

select tests.clear_authentication();
delete from public.documents where workspace_id = tests.id('workspace_b');
insert into private.upload_starts (user_id) select tests.id('ben') from generate_series(1, 20);

select tests.authenticate_as(tests.id('ben'));
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_b'), 'a.pdf', 'pdf', 'application/pdf', 10) $$,
  'P0001', 'You can upload 20 files an hour. Try again later.',
  'each user can start at most 20 uploads an hour'
);

select tests.clear_authentication();
select tests.store_fake_file('global-cap-test/filler.bin', 800::bigint * 1024 * 1024);

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$ select * from public.start_document_upload(tests.id('workspace_a'), 'a.pdf', 'pdf', 'application/pdf', 10) $$,
  'P0001', 'Uploads are paused on this demo because its storage is nearly full.',
  'new uploads stop once all stored files reach 800 MB'
);

select tests.authenticate_as(tests.id('dee'));
select is(
  (select u.max_documents || ' ' || u.max_total_bytes from public.document_usage(tests.id('workspace_a')) as u),
  '25 52428800',
  'members can see their workspace''s usage and limits'
);

select tests.authenticate_as(tests.id('ben'));
select is_empty(
  $$ select * from public.document_usage(tests.id('workspace_a')) $$,
  'non-members get no usage for another workspace'
);

select tests.clear_authentication();
select is(
  (select l.max_documents || ' ' || l.max_total_bytes || ' ' || l.max_uploads_per_hour
   from private.plan_limits('free') as l),
  '25 52428800 20',
  'the free plan limits come from one function'
);

select * from finish();
rollback;
