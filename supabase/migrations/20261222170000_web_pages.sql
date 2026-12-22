-- Stage 3: import a web page by its address.
--
-- A web page is a document with a source_url. Differences from a file:
--   * Nothing is kept in Storage. The ingest service downloads the page, reads
--     its text and saves the sections, so there is no file size to count.
--   * It can be refreshed: "Re-index" downloads the page again. When that
--     fails, the document stays Ready with its last good version, and
--     refresh_error_code says what went wrong.
--   * Its name is the page's title, set when a version goes live.
--
-- The address is checked three times: by the web app (friendly messages), here
-- (its shape), and by the ingest service, which is the one that matters. Only
-- the service knows which computer an address points to, so it alone refuses
-- private networks. See docs/decisions/0006-web-page-import.md.
--
-- Same rules as before: RLS on every table, the ingest_* functions are
-- security invoker and only the service_role may run them, and security
-- definer functions use an empty search_path.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------

alter table public.documents
  add column source_url text,
  add column refresh_error_code text check (refresh_error_code ~ '^[a-z_]{1,40}$'),
  alter column size_bytes drop not null;

comment on column public.documents.source_url is
  'The page this document was imported from. Empty for uploaded files.';
comment on column public.documents.refresh_error_code is
  'Why the last refresh of a web page failed, while its last good version stays searchable. Cleared by the next good one.';

alter table public.documents drop constraint documents_extension_check;
alter table public.documents add constraint documents_extension_check
  check (extension in ('pdf', 'md', 'txt', 'html'));

alter table public.documents drop constraint documents_content_type_matches_extension;
alter table public.documents add constraint documents_content_type_matches_extension check (
  (extension = 'pdf' and content_type = 'application/pdf')
  or (extension = 'md' and content_type = 'text/markdown')
  or (extension = 'txt' and content_type = 'text/plain')
  or (extension = 'html' and content_type = 'text/html')
);

-- The page links to this address, so it can only ever be a web address, in
-- plain ASCII (how browsers send every address), which also keeps it within
-- the size a unique index can hold.
alter table public.documents add constraint documents_source_url_check check (
  octet_length(source_url) <= 2000
  and octet_length(source_url) = char_length(source_url)
  and source_url ~ '^https?://[^[:space:][:cntrl:]]+$'
);

-- "html" means a web page: it has an address and no stored file.
alter table public.documents add constraint documents_web_page_or_file check (
  (extension = 'html') = (source_url is not null)
  and (extension = 'html') = (size_bytes is null)
);

-- A page is in a workspace once. Re-index refreshes it.
create unique index documents_workspace_id_source_url_idx
  on public.documents (workspace_id, source_url) where source_url is not null;

alter table public.documents drop constraint documents_error_code_check;
alter table public.documents add constraint documents_error_code_check check (
  error_code in (
    'empty_file', 'wrong_type', 'damaged_file', 'not_utf8', 'too_large', 'storage_limit',
    'duplicate', 'file_missing', 'upload_expired', 'processing_failed',
    'no_text', 'encrypted_pdf', 'unreadable_pdf', 'section_limit',
    'page_address', 'page_unreachable', 'page_not_found', 'page_refused', 'page_redirects',
    'page_too_large', 'page_not_html', 'page_no_text'
  )
);

-- A page's text and title can change between runs, so each run remembers its
-- own. They reach the document only when the run goes live.
alter table public.indexing_runs
  add column content_sha256 text check (content_sha256 ~ '^[0-9a-f]{64}$'),
  add column document_name text
    check (char_length(document_name) between 1 and 255 and document_name !~ '[[:cntrl:]]');

-- ---------------------------------------------------------------------------
-- 2. Triggers
-- ---------------------------------------------------------------------------

-- A web page has no stored file to remove.
drop trigger documents_queue_file_cleanup on public.documents;

create trigger documents_queue_file_cleanup
  after delete on public.documents
  for each row
  when (old.source_url is null)
  execute function private.queue_document_file_cleanup();

-- Live updates now carry the reason a refresh failed. It only changes together
-- with the status, so the triggers stay as they are. Names and addresses stay
-- out of these messages: the browser reads a page's new title from the table,
-- where RLS applies.
create or replace function private.broadcast_document_change()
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
      'refresh_error_code', new.refresh_error_code,
      'updated_at', new.updated_at,
      'section_count', new.section_count,
      'indexed_at', new.indexed_at,
      'index_duration_ms', new.index_duration_ms,
      'index_progress_done', new.index_progress_done,
      'index_progress_total', new.index_progress_total
    ),
    'document_status',
    'workspace:' || new.workspace_id::text || ':documents',
    true
  );
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Functions the web app calls (as the signed-in user)
-- ---------------------------------------------------------------------------

-- Raises when someone has used up their uploads for this hour. Imports and
-- page retries count too: each one makes our server contact another site.
create function private.assert_upload_rate(p_user_id uuid, p_plan text)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_max integer := (select l.max_uploads_per_hour from private.plan_limits(p_plan) as l);
begin
  if (
    select count(*) from private.upload_starts as u
    where u.user_id = p_user_id and u.created_at > now() - interval '1 hour'
  ) >= v_max then
    raise exception 'You can add or re-index % documents an hour. Try again later.', v_max
      using errcode = 'P0001', hint = 'quota_rate';
  end if;
end;
$$;

revoke all on function private.assert_upload_rate(uuid, text) from public, anon, authenticated, service_role;

-- Adds a web page and queues its first download. Checks the role and the
-- same limits as an upload, in one transaction.
create function public.import_web_page(p_workspace_id uuid, p_url text)
returns table (document_id uuid, job_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_url text := trim(p_url);
  v_plan text;
  v_max_documents integer;
  v_document_id uuid;
  v_job_id uuid;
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
    raise exception 'Only owners and admins can add documents.' using errcode = '42501';
  end if;

  -- The host part may not hold "@": no user names or passwords in addresses.
  if v_url is null or octet_length(v_url) > 2000 or octet_length(v_url) <> char_length(v_url)
    or v_url !~ '^https?://[^][:space:][:cntrl:]/?#@[]+([/?#][^[:space:][:cntrl:]]*)?$'
      and v_url !~ '^https?://\[[0-9a-fA-F:.]+\](:[0-9]+)?([/?#][^[:space:][:cntrl:]]*)?$' then
    raise exception 'Enter a web address that starts with http:// or https://.'
      using errcode = 'P0001', hint = 'invalid_url';
  end if;

  -- Lock the workspace row so two imports at the same moment can't both slip
  -- under a limit or add the same page twice.
  select w.plan into v_plan from public.workspaces as w where w.id = p_workspace_id for update;
  select l.max_documents into v_max_documents from private.plan_limits(v_plan) as l;

  if exists (
    select 1 from public.documents as d
    where d.workspace_id = p_workspace_id and d.source_url = v_url
  ) then
    raise exception 'This page is already in your documents. Use Re-index to fetch it again.'
      using errcode = 'P0001', hint = 'page_exists';
  end if;

  if (select count(*) from public.documents as d where d.workspace_id = p_workspace_id) >= v_max_documents then
    raise exception 'This workspace has reached its limit of % documents. Delete one to add another.',
      v_max_documents
      using errcode = 'P0001', hint = 'quota_documents';
  end if;

  perform private.assert_section_room(p_workspace_id, v_plan);
  perform private.assert_upload_rate(v_user_id, v_plan);
  perform private.assert_indexing_budget();

  -- Until the page's title is known, its host and path stand in for it.
  insert into public.documents (workspace_id, name, extension, content_type, source_url, status, uploaded_by)
  values (
    p_workspace_id,
    left(rtrim(regexp_replace(regexp_replace(v_url, '^https?://', ''), '[?#].*$', ''), '/'), 80),
    'html', 'text/html', v_url, 'queued', v_user_id
  )
  returning id into v_document_id;

  insert into public.ingestion_jobs (workspace_id, document_id)
  values (p_workspace_id, v_document_id)
  returning id into v_job_id;

  insert into private.upload_starts (user_id) values (v_user_id);

  return query select v_document_id, v_job_id;
end;
$$;

revoke all on function public.import_web_page(uuid, text) from public, anon, service_role;
grant execute on function public.import_web_page(uuid, text) to authenticated;

-- Retry, now for web pages too. A file is only worth retrying when processing
-- failed. A page can be retried after any failure, because its site may have
-- been fixed since, and every retry counts toward the hourly limit.
create or replace function public.retry_document(p_document_id uuid)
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

  if v_document.status <> 'failed'
    or (v_document.source_url is null and v_document.error_code <> 'processing_failed') then
    raise exception 'Only documents that failed processing can be retried.'
      using errcode = 'P0001', hint = 'not_retryable';
  end if;

  if v_document.source_url is not null then
    perform private.assert_upload_rate(
      v_user_id, (select w.plan from public.workspaces as w where w.id = v_document.workspace_id)
    );
    insert into private.upload_starts (user_id) values (v_user_id);
  end if;

  perform private.assert_indexing_budget();

  update public.documents set status = 'queued', error_code = null where id = v_document.id;

  insert into public.ingestion_jobs (workspace_id, document_id)
  values (v_document.workspace_id, v_document.id)
  returning id into v_job_id;

  return v_job_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Functions the ingest service calls (service_role only)
-- ---------------------------------------------------------------------------

-- The address of a web page the caller holds the lease for, or null.
create function public.ingest_source_url(p_job_id uuid, p_lease_id uuid)
returns text
language sql
set search_path = ''
as $$
  select d.source_url
  from private.leased_job(p_job_id, p_lease_id) as j
  join public.documents as d on d.id = j.document_id;
$$;

-- Marks a document as failed, with one exception: a web page that already has
-- a good version goes back to Ready and keeps it, with the reason next to it.
create function private.fail_document(p_document_id uuid, p_error_code text, p_duplicate_of uuid default null)
returns void
language sql
set search_path = ''
as $$
  update public.documents as d
  set status = case when was.has_version then 'ready' else 'failed' end,
      error_code = case when was.has_version then null else p_error_code end,
      refresh_error_code = case when was.has_version then p_error_code end,
      duplicate_of = coalesce(p_duplicate_of, d.duplicate_of),
      index_progress_done = null,
      index_progress_total = null
  from (
    select o.id, o.source_url is not null and o.active_run_id is not null as has_version
    from public.documents as o
    where o.id = p_document_id
  ) as was
  where d.id = was.id;
$$;

revoke all on function private.fail_document(uuid, text, uuid) from public, anon, authenticated;
grant execute on function private.fail_document(uuid, text, uuid) to service_role;

create or replace function private.fail_job_now(p_job public.ingestion_jobs, p_error_code text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  delete from public.indexing_runs as r where r.job_id = p_job.id and r.status = 'building';

  update public.ingestion_jobs
  set status = 'failed', lease_id = null, locked_until = null, finished_at = now(),
      last_error_code = p_error_code
  where id = p_job.id;

  perform private.fail_document(p_job.document_id, p_error_code);
end;
$$;

-- As before, with the page's title. The new parameter has a default, so the
-- service version that is live while this migration runs keeps working.
drop function public.ingest_begin_indexing(uuid, uuid, text, bigint, text, integer, integer);

create function public.ingest_begin_indexing(
  p_job_id uuid,
  p_lease_id uuid,
  p_content_sha256 text,
  p_size_bytes bigint,
  p_embedding_model text,
  p_section_count integer,
  p_page_count integer,
  p_document_name text default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs := private.leased_job(p_job_id, p_lease_id);
  v_plan text;
  v_original uuid;
  v_room integer;
  v_run_id uuid;
begin
  if v_job.id is null then
    return jsonb_build_object('outcome', 'stale');
  end if;

  if p_section_count is null or p_section_count < 1 then
    raise exception 'A run needs at least one section.' using errcode = '22023';
  end if;

  -- Serialize within the workspace, so two copies of one file can't both
  -- pass the duplicate check, and two documents can't both take the last room.
  select w.plan into v_plan from public.workspaces as w where w.id = v_job.workspace_id for update;

  select d.id into v_original
  from public.documents as d
  where d.workspace_id = v_job.workspace_id
    and d.status = 'ready'
    and d.content_sha256 = p_content_sha256
    and d.id <> v_job.document_id
  order by d.created_at
  limit 1;

  if v_original is not null then
    delete from public.indexing_runs as r where r.job_id = v_job.id and r.status = 'building';
    update public.ingestion_jobs
    set status = 'succeeded', lease_id = null, locked_until = null, finished_at = now()
    where id = v_job.id;
    update public.documents
    set content_sha256 = p_content_sha256, size_bytes = p_size_bytes
    where id = v_job.document_id and active_run_id is null;
    perform private.fail_document(v_job.document_id, 'duplicate', v_original);
    return jsonb_build_object('outcome', 'duplicate');
  end if;

  if p_section_count > private.max_document_sections() then
    perform private.fail_job_now(v_job, 'too_large');
    return jsonb_build_object('outcome', 'failed', 'error_code', 'too_large');
  end if;

  -- Room left in the workspace, not counting this document's current
  -- sections, which a re-index replaces.
  select l.max_sections - coalesce(sum(d.section_count) filter (
      where d.active_run_id is not null and d.id <> v_job.document_id
    ), 0)
  into v_room
  from private.retrieval_limits(v_plan) as l
  left join public.documents as d on d.workspace_id = v_job.workspace_id
  group by l.max_sections;

  if p_section_count > v_room
    or (select count(*) from public.document_chunks) + p_section_count > private.global_section_cap() then
    perform private.fail_job_now(v_job, 'section_limit');
    return jsonb_build_object('outcome', 'failed', 'error_code', 'section_limit');
  end if;

  -- A run left over from an earlier attempt of this job is started again.
  delete from public.indexing_runs as r where r.job_id = v_job.id and r.status = 'building';

  insert into public.indexing_runs
    (workspace_id, document_id, job_id, embedding_model, section_count, page_count, content_sha256, document_name)
  values (
    v_job.workspace_id, v_job.document_id, v_job.id, p_embedding_model, p_section_count, p_page_count,
    p_content_sha256, p_document_name
  )
  returning id into v_run_id;

  update public.documents
  set size_bytes = p_size_bytes, index_progress_done = 0, index_progress_total = p_section_count
  where id = v_job.document_id;

  return jsonb_build_object('outcome', 'started', 'run_id', v_run_id);
end;
$$;

-- As before, and the document now takes the run's fingerprint and title at
-- the moment the run goes live.
create or replace function public.ingest_finish_indexing(p_job_id uuid, p_lease_id uuid, p_run_id uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs := private.leased_job(p_job_id, p_lease_id);
  v_run public.indexing_runs;
  v_document public.documents;
  v_sha256 text;
  v_original uuid;
begin
  if v_job.id is null then
    return 'stale';
  end if;

  select * into v_run from public.indexing_runs as r
  where r.id = p_run_id and r.job_id = v_job.id and r.status = 'building'
  for update;

  if v_run.id is null then
    return 'stale';
  end if;

  if exists (select 1 from public.document_chunks as c where c.run_id = v_run.id and c.embedding is null)
    or (select count(*) from public.document_chunks as c where c.run_id = v_run.id) <> v_run.section_count then
    return 'incomplete';
  end if;

  -- Same lock as ingest_begin_indexing: two copies of one file that finish
  -- at the same moment can't both become Ready.
  perform 1 from public.workspaces as w where w.id = v_job.workspace_id for update;

  select * into v_document from public.documents as d where d.id = v_job.document_id;
  -- A run opened before this migration kept its fingerprint on the document.
  v_sha256 := coalesce(v_run.content_sha256, v_document.content_sha256);

  select d.id into v_original
  from public.documents as d
  where d.workspace_id = v_job.workspace_id
    and d.status = 'ready'
    and d.content_sha256 = v_sha256
    and d.id <> v_document.id
  order by d.created_at
  limit 1;

  update public.ingestion_jobs
  set status = 'succeeded', lease_id = null, locked_until = null, finished_at = now()
  where id = v_job.id;

  if v_original is not null then
    delete from public.indexing_runs where id = v_run.id;
    perform private.fail_document(v_document.id, 'duplicate', v_original);
    return 'duplicate';
  end if;

  update public.indexing_runs set status = 'active', finished_at = now() where id = v_run.id;

  update public.documents
  set status = 'ready', error_code = null, refresh_error_code = null, duplicate_of = null,
      name = coalesce(v_run.document_name, name),
      content_sha256 = v_sha256,
      active_run_id = v_run.id,
      indexed_model = v_run.embedding_model,
      section_count = v_run.section_count,
      indexed_at = now(),
      index_duration_ms = least(extract(epoch from now() - v_run.started_at) * 1000, 2147483647)::integer,
      index_progress_done = null, index_progress_total = null
  where id = v_document.id;

  -- The old sections go in the same transaction.
  delete from public.indexing_runs as r where r.document_id = v_document.id and r.id <> v_run.id;

  return 'ready';
end;
$$;

-- As before, plus the reasons a page can't be used.
create or replace function public.ingest_fail_job(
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
    'empty_file', 'wrong_type', 'damaged_file', 'not_utf8', 'too_large', 'file_missing',
    'no_text', 'encrypted_pdf', 'unreadable_pdf',
    'page_address', 'page_unreachable', 'page_not_found', 'page_refused', 'page_redirects',
    'page_too_large', 'page_not_html', 'page_no_text'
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
    perform private.fail_job_now(v_job, case when p_permanent then p_error_code else 'processing_failed' end);
    update public.ingestion_jobs set last_error_code = p_error_code where id = v_job.id;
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

-- As before. Documents whose job ran out of attempts now go through
-- fail_document, so a web page keeps its last good version here too.
create or replace function public.ingest_housekeeping()
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_expired integer;
  v_exhausted uuid[];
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
    returning j.id, j.document_id
  ),
  dropped_runs as (
    delete from public.indexing_runs as r
    using exhausted as e
    where r.job_id = e.id and r.status = 'building'
  )
  select coalesce(array_agg(e.document_id), '{}') into v_exhausted from exhausted as e;

  perform private.fail_document(x.document_id, 'processing_failed') from unnest(v_exhausted) as x (document_id);

  delete from private.upload_starts where created_at < now() - interval '1 day';
  delete from private.search_events where created_at < now() - interval '1 day';

  return jsonb_build_object('expired_uploads', v_expired, 'exhausted_jobs', cardinality(v_exhausted));
end;
$$;

revoke all on function public.ingest_source_url(uuid, uuid) from public, anon, authenticated;
revoke all on function public.ingest_begin_indexing(uuid, uuid, text, bigint, text, integer, integer, text)
  from public, anon, authenticated;
grant execute on function public.ingest_source_url(uuid, uuid) to service_role;
grant execute on function public.ingest_begin_indexing(uuid, uuid, text, bigint, text, integer, integer, text)
  to service_role;
