-- Stage 2: documents, ingestion jobs, upload quotas and storage cleanup.
--
-- How the pieces fit:
--   1. A user starts an upload: start_document_upload() checks the role and
--      every quota, then creates a "documents" row with status "uploading".
--   2. The browser uploads the file straight to Storage, at
--      "{workspace_id}/{document_id}.{ext}".
--   3. The web app calls queue_document(): it checks the file really arrived,
--      records its real size, and creates an "ingestion_jobs" row.
--   4. The Python ingest service claims the job with a lease, checks the file
--      and completes or fails the job through the ingest_* functions.
--   5. Every status change is broadcast to the workspace's private Realtime
--      topic, so the Documents page updates live.
--
-- Same rules as Stage 1: RLS on every table, policies "to authenticated",
-- helpers called through a sub-select, security definer functions with an
-- empty search_path and execute rights for "authenticated" only. The ingest_*
-- functions are the one exception: they are "security invoker" functions
-- that only the service_role (the Python service) may call.

-- ---------------------------------------------------------------------------
-- 1. Limits
-- ---------------------------------------------------------------------------

-- One place for every per-plan limit. The "pro" numbers are placeholders
-- until billing arrives in Stage 8.
create function private.plan_limits(p_plan text)
returns table (max_documents integer, max_total_bytes bigint, max_uploads_per_hour integer)
language sql
immutable
set search_path = ''
as $$
  select l.max_documents, l.max_total_bytes, l.max_uploads_per_hour
  from (
    values
      ('free', 25, 50::bigint * 1024 * 1024, 20),
      ('pro', 500, 1024::bigint * 1024 * 1024, 100)
  ) as l (plan, max_documents, max_total_bytes, max_uploads_per_hour)
  where l.plan = p_plan;
$$;

comment on function private.plan_limits(text) is
  'Document limits for each plan: count, total bytes and uploads per user per hour.';

-- Supabase Free includes 1 GB of file storage for the whole project. New
-- uploads stop at 80% of that, so the public demo can never fill it up.
create function private.global_storage_cap_bytes()
returns bigint
language sql
immutable
set search_path = ''
as $$
  select 800::bigint * 1024 * 1024;
$$;

-- The largest single file we accept: 10 MB. The storage bucket has the same limit.
create function private.max_file_bytes()
returns bigint
language sql
immutable
set search_path = ''
as $$
  select 10::bigint * 1024 * 1024;
$$;

revoke all on function private.plan_limits(text) from public, anon, authenticated;
revoke all on function private.global_storage_cap_bytes() from public, anon, authenticated;
revoke all on function private.max_file_bytes() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. documents: one row per uploaded file
-- ---------------------------------------------------------------------------

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- The original file name, for display only. It never goes into the
  -- storage path, so names in any language or with emoji are fine.
  name text not null
    check (char_length(name) between 1 and 255 and name !~ '[[:cntrl:]]'),
  extension text not null check (extension in ('pdf', 'md', 'txt')),
  content_type text not null,
  size_bytes bigint not null check (size_bytes between 1 and 10485760),
  storage_path text generated always as (workspace_id::text || '/' || id::text || '.' || extension) stored,
  status text not null default 'uploading'
    check (status in ('uploading', 'queued', 'processing', 'ready', 'failed')),
  error_code text check (
    error_code in (
      'empty_file', 'wrong_type', 'damaged_file', 'not_utf8', 'too_large', 'storage_limit',
      'duplicate', 'file_missing', 'upload_expired', 'processing_failed'
    )
  ),
  duplicate_of uuid references public.documents (id) on delete set null,
  content_sha256 text check (content_sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint documents_content_type_matches_extension check (
    (extension = 'pdf' and content_type = 'application/pdf')
    or (extension = 'md' and content_type = 'text/markdown')
    or (extension = 'txt' and content_type = 'text/plain')
  ),
  -- A failed document always says why; any other status never carries an error.
  constraint documents_error_code_only_when_failed check ((status = 'failed') = (error_code is not null))
);

comment on table public.documents is
  'Help documents uploaded to a workspace. Status moves uploading -> queued -> processing -> ready or failed.';
comment on column public.documents.error_code is
  'Why a document failed, from a fixed list. The web app turns each code into friendly text.';

create index documents_workspace_id_created_at_idx on public.documents (workspace_id, created_at desc);
-- The storage upload rule looks documents up by path.
create unique index documents_storage_path_idx on public.documents (storage_path);
create index documents_uploaded_by_idx on public.documents (uploaded_by);
create index documents_duplicate_of_idx on public.documents (duplicate_of);
-- Finds an earlier copy of the same file in the same workspace.
create index documents_workspace_id_content_sha256_idx
  on public.documents (workspace_id, content_sha256) where status = 'ready';
-- Finds uploads that never finished.
create index documents_uploading_created_at_idx
  on public.documents (created_at) where status = 'uploading';

create trigger documents_set_updated_at
  before update on public.documents
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. ingestion_jobs: one row per attempt to process a document
-- ---------------------------------------------------------------------------

create table public.ingestion_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  document_id uuid not null references public.documents (id) on delete cascade,
  status text not null default 'queued'
    check (status in ('queued', 'processing', 'succeeded', 'failed')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  -- When the job may next be claimed. Retries push this into the future.
  run_after timestamptz not null default now(),
  -- The lease: whoever claimed the job last holds lease_id until locked_until.
  -- Completing or failing needs the matching lease_id, so a slow or cut-off
  -- request can never overwrite a newer attempt.
  lease_id uuid,
  locked_until timestamptz,
  last_error_code text check (last_error_code ~ '^[a-z_]{1,40}$'),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  constraint ingestion_jobs_lease_only_while_processing
    check ((status = 'processing') = (lease_id is not null and locked_until is not null))
);

comment on table public.ingestion_jobs is
  'Work for the ingest service. Users never see this table; they see documents.status.';

create index ingestion_jobs_workspace_id_idx on public.ingestion_jobs (workspace_id);
create index ingestion_jobs_document_id_idx on public.ingestion_jobs (document_id);
create index ingestion_jobs_queued_run_after_idx
  on public.ingestion_jobs (run_after) where status = 'queued';
create index ingestion_jobs_processing_locked_until_idx
  on public.ingestion_jobs (locked_until) where status = 'processing';
-- At most one live job per document.
create unique index ingestion_jobs_one_live_job_per_document_idx
  on public.ingestion_jobs (document_id) where status in ('queued', 'processing');

-- ---------------------------------------------------------------------------
-- 4. Private bookkeeping tables (not exposed through the API)
-- ---------------------------------------------------------------------------

-- The cleanup outbox. Deleting a row from storage.objects with SQL leaves the
-- file in the bucket, so files are removed through the Storage API instead:
-- a trigger records the path here, and the ingest service's sweep deletes the
-- file and then the row.
create table private.storage_cleanup (
  id bigint generated always as identity primary key,
  bucket_id text not null,
  object_path text not null,
  queued_at timestamptz not null default now()
);

alter table private.storage_cleanup enable row level security;

-- One row per started upload, used for the "uploads per hour" limit. Kept
-- separately from documents so deleting a document doesn't reset the count.
create table private.upload_starts (
  user_id uuid not null,
  created_at timestamptz not null default now()
);

create index upload_starts_user_id_created_at_idx on private.upload_starts (user_id, created_at);
alter table private.upload_starts enable row level security;

-- ---------------------------------------------------------------------------
-- 5. Triggers on documents
-- ---------------------------------------------------------------------------

-- Queue the file for deletion whenever a document row goes away, including
-- when a whole workspace is deleted and its documents cascade.
create function private.queue_document_file_cleanup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.storage_cleanup (bucket_id, object_path)
  values ('documents', old.storage_path);
  return null;
end;
$$;

revoke all on function private.queue_document_file_cleanup() from public, anon, authenticated;

create trigger documents_queue_file_cleanup
  after delete on public.documents
  for each row execute function private.queue_document_file_cleanup();

-- Live status: send a small message to the workspace's private Realtime
-- topic. Only members can receive it (see the policy on realtime.messages).
create function private.broadcast_document_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform realtime.send(
      jsonb_build_object('id', old.id),
      'document_deleted',
      'workspace:' || old.workspace_id::text || ':documents',
      true
    );
    return null;
  end if;

  perform realtime.send(
    jsonb_build_object(
      'id', new.id,
      'status', new.status,
      'error_code', new.error_code,
      'updated_at', new.updated_at
    ),
    'document_status',
    'workspace:' || new.workspace_id::text || ':documents',
    true
  );
  return null;
end;
$$;

revoke all on function private.broadcast_document_change() from public, anon, authenticated;

create trigger documents_broadcast_insert
  after insert on public.documents
  for each row execute function private.broadcast_document_change();

create trigger documents_broadcast_status
  after update of status, error_code on public.documents
  for each row
  when (old.status is distinct from new.status or old.error_code is distinct from new.error_code)
  execute function private.broadcast_document_change();

create trigger documents_broadcast_delete
  after delete on public.documents
  for each row execute function private.broadcast_document_change();

-- ---------------------------------------------------------------------------
-- 6. Grants and RLS policies
-- ---------------------------------------------------------------------------

revoke all on public.documents from anon, authenticated;
grant select, delete on public.documents to authenticated;

-- Users never read or write jobs directly. The service_role keeps its access.
revoke all on public.ingestion_jobs from anon, authenticated;

alter table public.documents enable row level security;
alter table public.ingestion_jobs enable row level security;

create policy "documents: members can read"
  on public.documents for select to authenticated
  using (workspace_id in (select private.my_workspace_ids()));

create policy "documents: owners and admins can delete"
  on public.documents for delete to authenticated
  using (workspace_id in (select private.my_workspace_ids('{owner,admin}')));

-- The ingest service (service_role) needs the private bookkeeping tables.
grant usage on schema private to service_role;
grant select, insert, delete on private.storage_cleanup to service_role;
grant select, delete on private.upload_starts to service_role;

-- ---------------------------------------------------------------------------
-- 7. Storage: a private bucket and its upload rule
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 10485760, array['application/pdf', 'text/markdown', 'text/plain'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- A file may only be uploaded to the exact path of a document that is still
-- "uploading", by an owner or admin of that document's workspace. Users get
-- no read or delete rules on this bucket: downloads come in a later stage,
-- and deletes go through the cleanup outbox.
create policy "documents bucket: owners and admins upload to a pending document"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'documents'
    and exists (
      select 1
      from public.documents as d
      where d.storage_path = objects.name
        and d.status = 'uploading'
        and d.workspace_id in (select private.my_workspace_ids('{owner,admin}'))
    )
  );

-- ---------------------------------------------------------------------------
-- 8. Realtime: who may listen to a workspace's document topic
-- ---------------------------------------------------------------------------

create policy "realtime: members receive their workspace's document updates"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension in ('broadcast')
    and (select realtime.topic()) in (
      select 'workspace:' || ws_id::text || ':documents'
      from private.my_workspace_ids() as ws_id
    )
  );

-- ---------------------------------------------------------------------------
-- 9. Functions the web app calls (as the signed-in user)
-- ---------------------------------------------------------------------------

-- Starts an upload. Checks the role and every limit in one transaction, then
-- creates the document row. Errors use code P0001 with a hint the web app
-- maps to a friendly message.
create function public.start_document_upload(
  p_workspace_id uuid,
  p_name text,
  p_extension text,
  p_content_type text,
  p_size_bytes bigint
)
returns table (document_id uuid, storage_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_name text := trim(p_name);
  v_plan text;
  v_limits record;
  v_count integer;
  v_bytes bigint;
  v_recent integer;
  v_global bigint;
  v_document public.documents;
begin
  if v_user_id is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.workspace_members as m
    where m.workspace_id = p_workspace_id
      and m.user_id = v_user_id
      and m.role in ('owner', 'admin')
  ) then
    raise exception 'Only owners and admins can upload documents.' using errcode = '42501';
  end if;

  if v_name is null or char_length(v_name) not between 1 and 255 or v_name ~ '[[:cntrl:]]' then
    raise exception 'The file name must be 1 to 255 characters.' using errcode = '22023';
  end if;

  if p_size_bytes is null or p_size_bytes < 1 then
    raise exception 'This file is empty.' using errcode = 'P0001', hint = 'empty_file';
  end if;

  if p_size_bytes > private.max_file_bytes() then
    raise exception 'Files can be at most 10 MB.' using errcode = 'P0001', hint = 'too_large';
  end if;

  -- Lock the workspace row so two uploads started at the same moment can't
  -- both slip under a limit.
  select w.plan into v_plan
  from public.workspaces as w
  where w.id = p_workspace_id
  for update;

  select * into v_limits from private.plan_limits(v_plan);

  select count(*), coalesce(sum(d.size_bytes), 0)
  into v_count, v_bytes
  from public.documents as d
  where d.workspace_id = p_workspace_id;

  if v_count >= v_limits.max_documents then
    raise exception 'This workspace has reached its limit of % documents. Delete one to add another.',
      v_limits.max_documents
      using errcode = 'P0001', hint = 'quota_documents';
  end if;

  if v_bytes + p_size_bytes > v_limits.max_total_bytes then
    raise exception 'This workspace has reached its storage limit of % MB.',
      v_limits.max_total_bytes / 1024 / 1024
      using errcode = 'P0001', hint = 'quota_storage';
  end if;

  select count(*) into v_recent
  from private.upload_starts as u
  where u.user_id = v_user_id
    and u.created_at > now() - interval '1 hour';

  if v_recent >= v_limits.max_uploads_per_hour then
    raise exception 'You can upload % files an hour. Try again later.', v_limits.max_uploads_per_hour
      using errcode = 'P0001', hint = 'quota_rate';
  end if;

  -- Everything already stored, plus uploads in progress, across all buckets.
  select
    coalesce((select sum((o.metadata ->> 'size')::bigint) from storage.objects as o), 0)
    + coalesce((select sum(d.size_bytes) from public.documents as d where d.status = 'uploading'), 0)
  into v_global;

  if v_global + p_size_bytes > private.global_storage_cap_bytes() then
    raise exception 'Uploads are paused on this demo because its storage is nearly full.'
      using errcode = 'P0001', hint = 'quota_global';
  end if;

  insert into public.documents (workspace_id, name, extension, content_type, size_bytes, uploaded_by)
  values (p_workspace_id, v_name, lower(p_extension), p_content_type, p_size_bytes, v_user_id)
  returning * into v_document;

  insert into private.upload_starts (user_id) values (v_user_id);

  return query select v_document.id, v_document.storage_path;
end;
$$;

revoke all on function public.start_document_upload(uuid, text, text, text, bigint) from public, anon, service_role;
grant execute on function public.start_document_upload(uuid, text, text, text, bigint) to authenticated;

-- Finishes an upload: checks the file is really in Storage, records its real
-- size and queues a job. Returns the job id, or null when the document failed
-- a check (its status and error_code then say why).
create function public.queue_document(p_document_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_document public.documents;
  v_size bigint;
  v_plan text;
  v_other_bytes bigint;
  v_job_id uuid;
begin
  if v_user_id is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  select * into v_document
  from public.documents as d
  where d.id = p_document_id
  for update;

  if v_document.id is null or not exists (
    select 1 from public.workspace_members as m
    where m.workspace_id = v_document.workspace_id
      and m.user_id = v_user_id
      and m.role in ('owner', 'admin')
  ) then
    raise exception 'Document not found.' using errcode = 'P0001', hint = 'document_not_found';
  end if;

  if v_document.status <> 'uploading' then
    raise exception 'This document has already been queued.' using errcode = 'P0001', hint = 'already_queued';
  end if;

  select (o.metadata ->> 'size')::bigint into v_size
  from storage.objects as o
  where o.bucket_id = 'documents' and o.name = v_document.storage_path;

  if v_size is null then
    raise exception 'The upload has not arrived yet. Try again.' using errcode = 'P0001', hint = 'upload_not_found';
  end if;

  if v_size < 1 then
    update public.documents set status = 'failed', error_code = 'empty_file' where id = v_document.id;
    return null;
  end if;

  if v_size > private.max_file_bytes() then
    update public.documents set status = 'failed', error_code = 'too_large', size_bytes = private.max_file_bytes()
    where id = v_document.id;
    return null;
  end if;

  -- The size given at the start came from the browser. Check the workspace
  -- limit again with the real size.
  select w.plan into v_plan from public.workspaces as w where w.id = v_document.workspace_id;
  select coalesce(sum(d.size_bytes), 0) into v_other_bytes
  from public.documents as d
  where d.workspace_id = v_document.workspace_id and d.id <> v_document.id;

  if v_other_bytes + v_size > (select l.max_total_bytes from private.plan_limits(v_plan) as l) then
    update public.documents set status = 'failed', error_code = 'storage_limit', size_bytes = v_size
    where id = v_document.id;
    return null;
  end if;

  update public.documents set status = 'queued', size_bytes = v_size where id = v_document.id;

  insert into public.ingestion_jobs (workspace_id, document_id)
  values (v_document.workspace_id, v_document.id)
  returning id into v_job_id;

  return v_job_id;
end;
$$;

revoke all on function public.queue_document(uuid) from public, anon, service_role;
grant execute on function public.queue_document(uuid) to authenticated;

-- Tries a document again after it failed with "processing_failed" (three
-- temporary errors in a row). Other failures are about the file itself, so
-- retrying them would fail the same way.
create function public.retry_document(p_document_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_document public.documents;
  v_job_id uuid;
begin
  if v_user_id is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  select * into v_document
  from public.documents as d
  where d.id = p_document_id
  for update;

  if v_document.id is null or not exists (
    select 1 from public.workspace_members as m
    where m.workspace_id = v_document.workspace_id
      and m.user_id = v_user_id
      and m.role in ('owner', 'admin')
  ) then
    raise exception 'Document not found.' using errcode = 'P0001', hint = 'document_not_found';
  end if;

  if v_document.status <> 'failed' or v_document.error_code <> 'processing_failed' then
    raise exception 'Only documents that failed processing can be retried.'
      using errcode = 'P0001', hint = 'not_retryable';
  end if;

  update public.documents set status = 'queued', error_code = null where id = v_document.id;

  insert into public.ingestion_jobs (workspace_id, document_id)
  values (v_document.workspace_id, v_document.id)
  returning id into v_job_id;

  return v_job_id;
end;
$$;

revoke all on function public.retry_document(uuid) from public, anon, service_role;
grant execute on function public.retry_document(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. Functions the ingest service calls (service_role only)
-- ---------------------------------------------------------------------------
-- These are "security invoker": they run with the caller's rights. Only the
-- service_role may execute them, and it already bypasses RLS, so they need
-- no extra powers. Each takes the lease_id it was given, so it can only
-- finish the attempt it started.

-- Shared by both claim functions: marks the chosen jobs as processing with a
-- fresh lease, moves their documents to "processing" and returns what the
-- worker needs. Not callable from the API.
create function private.claim_jobs(p_job_ids uuid[])
returns table (
  job_id uuid,
  lease_id uuid,
  attempt integer,
  document_id uuid,
  workspace_id uuid,
  storage_path text,
  extension text,
  document_name text
)
language plpgsql
set search_path = ''
as $$
begin
  return query
  with claimed as (
    update public.ingestion_jobs as j
    set status = 'processing',
        attempts = j.attempts + 1,
        lease_id = gen_random_uuid(),
        locked_until = now() + interval '5 minutes',
        started_at = now(),
        last_error_code = null
    where j.id = any (p_job_ids)
    returning j.id, j.lease_id, j.attempts, j.document_id, j.workspace_id
  ),
  moved as (
    update public.documents as d
    set status = 'processing'
    from claimed as c
    where d.id = c.document_id and d.status <> 'processing'
    returning d.id
  )
  select c.id, c.lease_id, c.attempts, d.id, d.workspace_id, d.storage_path, d.extension, d.name
  from claimed as c
  join public.documents as d on d.id = c.document_id;
end;
$$;

revoke all on function private.claim_jobs(uuid[]) from public, anon, authenticated;
grant execute on function private.claim_jobs(uuid[]) to service_role;

-- The doorbell: claim one specific job, if it is still waiting. A second
-- doorbell for the same job finds nothing to claim.
create function public.ingest_claim_job(p_job_id uuid)
returns table (
  job_id uuid,
  lease_id uuid,
  attempt integer,
  document_id uuid,
  workspace_id uuid,
  storage_path text,
  extension text,
  document_name text
)
language plpgsql
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  select array_agg(j.id) into v_ids
  from (
    select j.id
    from public.ingestion_jobs as j
    where j.id = p_job_id
      and j.status = 'queued'
      and j.run_after <= now()
    for update skip locked
  ) as j;

  if v_ids is null then
    return;
  end if;

  return query select * from private.claim_jobs(v_ids);
end;
$$;

-- The sweep: claim up to p_max_jobs jobs that are due. That means queued jobs
-- whose wait is over, and jobs whose lease expired (the request handling them
-- was cut off) that still have attempts left.
create function public.ingest_claim_due_jobs(p_max_jobs integer default 1)
returns table (
  job_id uuid,
  lease_id uuid,
  attempt integer,
  document_id uuid,
  workspace_id uuid,
  storage_path text,
  extension text,
  document_name text
)
language plpgsql
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  select array_agg(j.id) into v_ids
  from (
    select j.id
    from public.ingestion_jobs as j
    where (j.status = 'queued' and j.run_after <= now())
       or (j.status = 'processing' and j.locked_until < now() and j.attempts < 3)
    order by j.run_after, j.created_at
    limit greatest(p_max_jobs, 0)
    for update skip locked
  ) as j;

  if v_ids is null then
    return;
  end if;

  return query select * from private.claim_jobs(v_ids);
end;
$$;

-- Finishes an attempt successfully. Returns 'ready', 'duplicate' or 'stale'
-- (the lease no longer matches, or the document was deleted meanwhile).
create function public.ingest_complete_job(
  p_job_id uuid,
  p_lease_id uuid,
  p_content_sha256 text,
  p_size_bytes bigint
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs;
  v_original uuid;
begin
  select * into v_job
  from public.ingestion_jobs as j
  where j.id = p_job_id and j.status = 'processing' and j.lease_id = p_lease_id
  for update;

  if v_job.id is null then
    return 'stale';
  end if;

  -- Serialize completions within a workspace, so two copies of the same file
  -- finishing at the same moment can't both become "ready".
  perform 1 from public.workspaces as w where w.id = v_job.workspace_id for update;

  select d.id into v_original
  from public.documents as d
  where d.workspace_id = v_job.workspace_id
    and d.status = 'ready'
    and d.content_sha256 = p_content_sha256
    and d.id <> v_job.document_id
  order by d.created_at
  limit 1;

  update public.ingestion_jobs
  set status = 'succeeded', lease_id = null, locked_until = null, finished_at = now()
  where id = v_job.id;

  if v_original is not null then
    update public.documents
    set status = 'failed', error_code = 'duplicate', duplicate_of = v_original,
        content_sha256 = p_content_sha256, size_bytes = p_size_bytes
    where id = v_job.document_id;
    return 'duplicate';
  end if;

  update public.documents
  set status = 'ready', error_code = null, content_sha256 = p_content_sha256, size_bytes = p_size_bytes
  where id = v_job.document_id;
  return 'ready';
end;
$$;

-- Records a failed attempt. Permanent errors (the file itself is wrong) fail
-- the document at once. Temporary errors retry after 1 minute, then after 5;
-- after the third attempt the document fails with "processing_failed".
-- Returns 'failed', 'retry_scheduled' or 'stale'.
create function public.ingest_fail_job(
  p_job_id uuid,
  p_lease_id uuid,
  p_error_code text,
  p_permanent boolean
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs;
begin
  if p_permanent and p_error_code not in (
    'empty_file', 'wrong_type', 'damaged_file', 'not_utf8', 'too_large', 'file_missing'
  ) then
    raise exception 'Unknown permanent error code: %', p_error_code using errcode = '22023';
  end if;

  select * into v_job
  from public.ingestion_jobs as j
  where j.id = p_job_id and j.status = 'processing' and j.lease_id = p_lease_id
  for update;

  if v_job.id is null then
    return 'stale';
  end if;

  if p_permanent or v_job.attempts >= 3 then
    update public.ingestion_jobs
    set status = 'failed', lease_id = null, locked_until = null, finished_at = now(),
        last_error_code = p_error_code
    where id = v_job.id;

    update public.documents
    set status = 'failed', error_code = case when p_permanent then p_error_code else 'processing_failed' end
    where id = v_job.document_id;
    return 'failed';
  end if;

  update public.ingestion_jobs
  set status = 'queued', lease_id = null, locked_until = null, last_error_code = p_error_code,
      run_after = now() + case when v_job.attempts = 1 then interval '1 minute' else interval '5 minutes' end
  where id = v_job.id;

  update public.documents set status = 'queued' where id = v_job.document_id;
  return 'retry_scheduled';
end;
$$;

-- Housekeeping the sweep runs first: expire uploads that never finished, fail
-- jobs whose last attempt was cut off, and forget old rate-limit rows.
create function public.ingest_housekeeping()
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_expired integer;
  v_exhausted integer;
begin
  with expired as (
    update public.documents as d
    set status = 'failed', error_code = 'upload_expired'
    where d.status = 'uploading' and d.created_at < now() - interval '2 hours'
    returning d.storage_path
  ),
  queued_cleanup as (
    insert into private.storage_cleanup (bucket_id, object_path)
    select 'documents', e.storage_path from expired as e
    returning 1
  )
  select count(*) into v_expired from queued_cleanup;

  with exhausted as (
    update public.ingestion_jobs as j
    set status = 'failed', lease_id = null, locked_until = null, finished_at = now(),
        last_error_code = 'lease_expired'
    where j.status = 'processing' and j.locked_until < now() and j.attempts >= 3
    returning j.document_id
  ),
  failed_documents as (
    update public.documents as d
    set status = 'failed', error_code = 'processing_failed'
    from exhausted as e
    where d.id = e.document_id
    returning 1
  )
  select count(*) into v_exhausted from failed_documents;

  delete from private.upload_starts where created_at < now() - interval '1 day';

  return jsonb_build_object('expired_uploads', v_expired, 'exhausted_jobs', v_exhausted);
end;
$$;

-- The next files to delete from Storage (at most 1000, the Storage API's
-- limit per call). The service deletes them, then calls ingest_finish_cleanup.
create function public.ingest_take_cleanup_batch(p_limit integer default 1000)
returns table (id bigint, bucket_id text, object_path text)
language sql
set search_path = ''
as $$
  select c.id, c.bucket_id, c.object_path
  from private.storage_cleanup as c
  order by c.id
  limit least(greatest(p_limit, 0), 1000);
$$;

create function public.ingest_finish_cleanup(p_ids bigint[])
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from private.storage_cleanup where id = any (p_ids);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Lock every ingest_* function down to the service_role.
revoke all on function public.ingest_claim_job(uuid) from public, anon, authenticated;
revoke all on function public.ingest_claim_due_jobs(integer) from public, anon, authenticated;
revoke all on function public.ingest_complete_job(uuid, uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.ingest_fail_job(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.ingest_housekeeping() from public, anon, authenticated;
revoke all on function public.ingest_take_cleanup_batch(integer) from public, anon, authenticated;
revoke all on function public.ingest_finish_cleanup(bigint[]) from public, anon, authenticated;

grant execute on function public.ingest_claim_job(uuid) to service_role;
grant execute on function public.ingest_claim_due_jobs(integer) to service_role;
grant execute on function public.ingest_complete_job(uuid, uuid, text, bigint) to service_role;
grant execute on function public.ingest_fail_job(uuid, uuid, text, boolean) to service_role;
grant execute on function public.ingest_housekeeping() to service_role;
grant execute on function public.ingest_take_cleanup_batch(integer) to service_role;
grant execute on function public.ingest_finish_cleanup(bigint[]) to service_role;
