-- Stage 3: documents become searchable sections.
--
-- How indexing works now:
--   1. The ingest service claims a job (unchanged from Stage 2), reads the
--      file and cuts its text into sections.
--   2. ingest_begin_indexing() checks for a duplicate and every section
--      limit, then opens an "indexing run". ingest_add_sections() saves the
--      sections with their embeddings still empty.
--   3. The service fills in embeddings in batches of about 40 seconds of work
--      (ingest_save_embeddings). If more remain, ingest_continue_later() puts
--      the job back and the database rings the service's doorbell at once.
--   4. When every section has its embedding, ingest_finish_indexing()
--      switches the document over to the new run in one transaction and
--      deletes the old run's sections. Search never sees a half-done document.
--
-- Every run records which embedding model made it. Search only uses runs
-- from the current model, so two kinds of embeddings are never mixed.
--
-- Same rules as before: RLS on every table, the ingest_* functions are
-- security invoker and only the service_role may run them, and security
-- definer functions use an empty search_path.

create extension if not exists vector with schema extensions;

-- ---------------------------------------------------------------------------
-- 1. Limits
-- ---------------------------------------------------------------------------

-- The embedding model that search uses. Changing models means a new
-- migration that changes this value, the service setting, and a re-index.
create function private.current_embedding_model()
returns text
language sql
immutable
set search_path = ''
as $$
  select 'BAAI/bge-small-en-v1.5@5c38ec7c405ec4b44b94cc5a9bb96e735b38267a:int8';
$$;

-- Section and search limits for each plan. Sections are what fill the
-- database and use Vercel CPU, so they get their own budget.
-- The "pro" numbers are placeholders until billing arrives in Stage 8.
create function private.retrieval_limits(p_plan text)
returns table (max_sections integer, max_searches_per_hour integer)
language sql
immutable
set search_path = ''
as $$
  select l.max_sections, l.max_searches_per_hour
  from (
    values
      ('free', 2000, 60),
      ('pro', 20000, 600)
  ) as l (plan, max_sections, max_searches_per_hour)
  where l.plan = p_plan;
$$;

-- Sections across the whole demo. New uploads stop here, so the free
-- database (500 MB) always has room. See docs/running-costs.md.
create function private.global_section_cap()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 40000;
$$;

-- The most sections one document may have. A bigger document fails with
-- "too_large", which keeps every indexing job small and predictable.
create function private.max_document_sections()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 800;
$$;

-- Indexing stops for the month once it has used this much CPU time: half of
-- the 4 hours a month Vercel Hobby includes. Search keeps working.
create function private.monthly_indexing_cpu_budget_ms()
returns bigint
language sql
immutable
set search_path = ''
as $$
  select 2::bigint * 60 * 60 * 1000;
$$;

revoke all on function private.current_embedding_model() from public, anon, authenticated;
revoke all on function private.retrieval_limits(text) from public, anon, authenticated;
revoke all on function private.global_section_cap() from public, anon, authenticated;
revoke all on function private.max_document_sections() from public, anon, authenticated;
revoke all on function private.monthly_indexing_cpu_budget_ms() from public, anon, authenticated;
-- The ingest_* functions run as the service_role and check these limits.
grant execute on function private.retrieval_limits(text) to service_role;
grant execute on function private.global_section_cap() to service_role;
grant execute on function private.max_document_sections() to service_role;

-- CPU time spent indexing, per calendar month (UTC).
create table private.indexing_cpu_months (
  month date primary key,
  cpu_ms bigint not null default 0 check (cpu_ms >= 0)
);

alter table private.indexing_cpu_months enable row level security;
grant select, insert, update on private.indexing_cpu_months to service_role;

-- Raises when this month's indexing budget is used up. Uploads, retries and
-- re-indexing call it before they create work.
create function private.assert_indexing_budget()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce((
    select m.cpu_ms from private.indexing_cpu_months as m
    where m.month = date_trunc('month', now() at time zone 'utc')::date
  ), 0) >= private.monthly_indexing_cpu_budget_ms() then
    raise exception 'The demo''s indexing budget for this month is used up. It resets on the 1st.'
      using errcode = 'P0001', hint = 'indexing_budget';
  end if;
end;
$$;

revoke all on function private.assert_indexing_budget() from public, anon, authenticated;

-- One row per search, for the searches-per-hour limit. The sweep's
-- housekeeping forgets rows older than a day.
create table private.search_events (
  user_id uuid not null,
  created_at timestamptz not null default now()
);

create index search_events_user_id_created_at_idx on private.search_events (user_id, created_at);
alter table private.search_events enable row level security;
grant select, delete on private.search_events to service_role;

-- ---------------------------------------------------------------------------
-- 2. indexing_runs: one row per attempt to build a document's sections
-- ---------------------------------------------------------------------------

create table public.indexing_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  document_id uuid not null references public.documents (id) on delete cascade,
  job_id uuid references public.ingestion_jobs (id) on delete set null,
  -- Name, revision and precision, for example
  -- "BAAI/bge-small-en-v1.5@5c38ec7...:int8".
  embedding_model text not null check (char_length(embedding_model) between 1 and 200),
  status text not null default 'building' check (status in ('building', 'active')),
  section_count integer not null check (section_count >= 1),
  sections_embedded integer not null default 0 check (sections_embedded >= 0),
  page_count integer check (page_count >= 1),
  cpu_ms bigint not null default 0 check (cpu_ms >= 0),
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

comment on table public.indexing_runs is
  'One attempt to build a document''s sections. Users never see this table; they see documents.section_count.';

create index indexing_runs_workspace_id_idx on public.indexing_runs (workspace_id);
create index indexing_runs_document_id_idx on public.indexing_runs (document_id);
create index indexing_runs_job_id_idx on public.indexing_runs (job_id);

revoke all on public.indexing_runs from anon, authenticated;
alter table public.indexing_runs enable row level security;

-- ---------------------------------------------------------------------------
-- 3. document_chunks: the searchable sections
-- ---------------------------------------------------------------------------

create table public.document_chunks (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  document_id uuid not null references public.documents (id) on delete cascade,
  run_id uuid not null references public.indexing_runs (id) on delete cascade,
  -- Order within the document, from 0.
  ordinal integer not null check (ordinal >= 0),
  -- The heading path, for example "Shipping > International". Empty when the
  -- text sits under no heading.
  heading text not null default '' check (char_length(heading) <= 1000),
  content text not null check (char_length(content) between 1 and 20000),
  page_start integer check (page_start >= 1),
  page_end integer check (page_end >= page_start),
  -- Tokens the model reads for this section: heading, text, [CLS] and [SEP].
  token_count integer not null check (token_count between 1 and 512),
  -- 384 numbers stored as 16-bit floats, which halves the size. Empty until
  -- the service fills it in.
  embedding extensions.halfvec(384),
  -- Keyword search. Headings weigh more than body text.
  fts tsvector generated always as (
    setweight(to_tsvector('english'::regconfig, heading), 'A')
    || setweight(to_tsvector('english'::regconfig, content), 'B')
  ) stored,
  constraint document_chunks_run_id_ordinal_key unique (run_id, ordinal),
  constraint document_chunks_pages_together check ((page_start is null) = (page_end is null))
);

comment on table public.document_chunks is
  'Sections of documents, with an embedding for meaning search and a tsvector for keyword search.';

create index document_chunks_workspace_id_document_id_idx on public.document_chunks (workspace_id, document_id);
create index document_chunks_document_id_idx on public.document_chunks (document_id);
create index document_chunks_embedding_idx
  on public.document_chunks using hnsw (embedding extensions.halfvec_cosine_ops);
create index document_chunks_fts_idx on public.document_chunks using gin (fts);
-- Finds the sections still waiting for an embedding.
create index document_chunks_pending_idx on public.document_chunks (run_id, ordinal) where embedding is null;

revoke all on public.document_chunks from anon, authenticated;
grant select on public.document_chunks to authenticated;
alter table public.document_chunks enable row level security;

create policy "document_chunks: members can read"
  on public.document_chunks for select to authenticated
  using (workspace_id in (select private.my_workspace_ids()));

-- ---------------------------------------------------------------------------
-- 4. documents: which run is live, and indexing progress
-- ---------------------------------------------------------------------------

alter table public.documents
  add column active_run_id uuid references public.indexing_runs (id) on delete set null,
  add column indexed_model text,
  add column section_count integer check (section_count >= 1),
  add column indexed_at timestamptz,
  add column index_duration_ms integer check (index_duration_ms >= 0),
  add column index_progress_done integer check (index_progress_done >= 0),
  add column index_progress_total integer check (index_progress_total >= 1);

comment on column public.documents.active_run_id is
  'The indexing run search uses. A re-index builds a new run and switches over in one step.';
comment on column public.documents.index_progress_done is
  'Sections embedded so far while indexing, for "Indexing: 120 of 420 sections". Empty otherwise.';

create index documents_active_run_id_idx on public.documents (active_run_id);

alter table public.documents drop constraint documents_error_code_check;
alter table public.documents add constraint documents_error_code_check check (
  error_code in (
    'empty_file', 'wrong_type', 'damaged_file', 'not_utf8', 'too_large', 'storage_limit',
    'duplicate', 'file_missing', 'upload_expired', 'processing_failed',
    'no_text', 'encrypted_pdf', 'unreadable_pdf', 'section_limit'
  )
);

-- Live updates now carry indexing progress and the section count too.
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

drop trigger documents_broadcast_status on public.documents;

create trigger documents_broadcast_status
  after update of status, error_code, section_count, index_progress_done, index_progress_total
  on public.documents
  for each row
  when (
    old.status is distinct from new.status
    or old.error_code is distinct from new.error_code
    or old.section_count is distinct from new.section_count
    or old.index_progress_done is distinct from new.index_progress_done
    or old.index_progress_total is distinct from new.index_progress_total
  )
  execute function private.broadcast_document_change();

-- ---------------------------------------------------------------------------
-- 5. Limits on uploads, retries and re-indexing
-- ---------------------------------------------------------------------------

-- Sections a workspace uses now: the live run of each of its documents.
create function private.workspace_section_count(p_workspace_id uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(d.section_count), 0)::integer
  from public.documents as d
  where d.workspace_id = p_workspace_id and d.active_run_id is not null;
$$;

revoke all on function private.workspace_section_count(uuid) from public, anon, authenticated;

-- Raises when a workspace or the whole demo has no room for more sections.
create function private.assert_section_room(p_workspace_id uuid, p_plan text)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_max integer := (select l.max_sections from private.retrieval_limits(p_plan) as l);
begin
  if private.workspace_section_count(p_workspace_id) >= v_max then
    raise exception 'This workspace has reached its limit of % sections. Delete a document to make room.', v_max
      using errcode = 'P0001', hint = 'quota_sections';
  end if;

  if (select count(*) from public.document_chunks) >= private.global_section_cap() then
    raise exception 'Uploads are paused on this demo because its search index is nearly full.'
      using errcode = 'P0001', hint = 'quota_global';
  end if;
end;
$$;

revoke all on function private.assert_section_room(uuid, text) from public, anon, authenticated;

-- Stage 2's upload start, plus the section limits and the monthly indexing
-- budget. Everything else is unchanged.
create or replace function public.start_document_upload(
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

  perform private.assert_section_room(p_workspace_id, v_plan);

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

  perform private.assert_indexing_budget();

  insert into public.documents (workspace_id, name, extension, content_type, size_bytes, uploaded_by)
  values (p_workspace_id, v_name, lower(p_extension), p_content_type, p_size_bytes, v_user_id)
  returning * into v_document;

  insert into private.upload_starts (user_id) values (v_user_id);

  return query select v_document.id, v_document.storage_path;
end;
$$;

-- Stage 2's retry, plus the monthly indexing budget.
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

  if v_document.status <> 'failed' or v_document.error_code <> 'processing_failed' then
    raise exception 'Only documents that failed processing can be retried.'
      using errcode = 'P0001', hint = 'not_retryable';
  end if;

  perform private.assert_indexing_budget();

  update public.documents set status = 'queued', error_code = null where id = v_document.id;

  insert into public.ingestion_jobs (workspace_id, document_id)
  values (v_document.workspace_id, v_document.id)
  returning id into v_job_id;

  return v_job_id;
end;
$$;

-- Builds a Ready document's sections again, for example after the model or
-- the way text is split changes. The old sections stay searchable until the
-- new ones are complete. Counts toward the uploads-per-hour limit.
create function public.reindex_document(p_document_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_document public.documents;
  v_plan text;
  v_recent integer;
  v_max_per_hour integer;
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

  if v_document.status <> 'ready' then
    raise exception 'Only Ready documents can be indexed again.' using errcode = 'P0001', hint = 'not_reindexable';
  end if;

  select w.plan into v_plan from public.workspaces as w where w.id = v_document.workspace_id;
  select l.max_uploads_per_hour into v_max_per_hour from private.plan_limits(v_plan) as l;

  select count(*) into v_recent
  from private.upload_starts as u
  where u.user_id = v_user_id
    and u.created_at > now() - interval '1 hour';

  if v_recent >= v_max_per_hour then
    raise exception 'You can upload or re-index % files an hour. Try again later.', v_max_per_hour
      using errcode = 'P0001', hint = 'quota_rate';
  end if;

  perform private.assert_indexing_budget();

  update public.documents set status = 'queued' where id = v_document.id;

  insert into public.ingestion_jobs (workspace_id, document_id)
  values (v_document.workspace_id, v_document.id)
  returning id into v_job_id;

  insert into private.upload_starts (user_id) values (v_user_id);

  return v_job_id;
end;
$$;

revoke all on function public.reindex_document(uuid) from public, anon, service_role;
grant execute on function public.reindex_document(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Ringing the doorbell from the database
-- ---------------------------------------------------------------------------

-- Sends a signed POST to the ingest service through pg_net. The request
-- leaves after this transaction commits. Returns the pg_net request id, or
-- null when the Vault secrets aren't set.
create function private.post_to_ingest(p_path text, p_body jsonb)
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_msg_id text := 'msg_db_' || replace(gen_random_uuid()::text, '-', '');
  v_timestamp bigint := extract(epoch from now())::bigint;
begin
  select s.decrypted_secret into v_url
  from vault.decrypted_secrets as s
  where s.name = 'ingest_service_url';

  select s.decrypted_secret into v_secret
  from vault.decrypted_secrets as s
  where s.name = 'ingest_signing_secret';

  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    return null;
  end if;

  return net.http_post(
    url := rtrim(v_url, '/') || p_path,
    body := p_body,
    headers := private.standard_webhook_headers(v_msg_id, v_timestamp, p_body::text, v_secret)
      || jsonb_build_object('content-type', 'application/json'),
    timeout_milliseconds := 60000
  );
end;
$$;

revoke all on function private.post_to_ingest(text, jsonb) from public, anon, authenticated, service_role;

-- Rings the doorbell whenever a job is put back ready to run at once (more
-- sections are waiting). Retries wait 1 or 5 minutes, so they are left to
-- the sweep. A trigger, so only the database owner ever reads the secret.
create function private.ring_ingest_for_waiting_job()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.post_to_ingest('/v1/jobs', jsonb_build_object('job_id', new.id));
  return null;
end;
$$;

revoke all on function private.ring_ingest_for_waiting_job() from public, anon, authenticated, service_role;

create trigger ingestion_jobs_ring_when_continued
  after update of status on public.ingestion_jobs
  for each row
  when (old.status = 'processing' and new.status = 'queued' and new.run_after <= now())
  execute function private.ring_ingest_for_waiting_job();

-- ---------------------------------------------------------------------------
-- 7. Functions the ingest service calls (service_role only)
-- ---------------------------------------------------------------------------

-- Checks the caller still holds the job's lease. Returns the job, or null.
create function private.leased_job(p_job_id uuid, p_lease_id uuid)
returns public.ingestion_jobs
language sql
set search_path = ''
as $$
  select j.* from public.ingestion_jobs as j
  where j.id = p_job_id and j.status = 'processing' and j.lease_id = p_lease_id
  for update;
$$;

revoke all on function private.leased_job(uuid, uuid) from public, anon, authenticated;
grant execute on function private.leased_job(uuid, uuid) to service_role;

-- Fails a document for good and ends its job. Used for file problems found
-- while indexing (too many sections, no room left).
create function private.fail_job_now(p_job public.ingestion_jobs, p_error_code text)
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

  update public.documents
  set status = 'failed', error_code = p_error_code, index_progress_done = null, index_progress_total = null
  where id = p_job.document_id;
end;
$$;

revoke all on function private.fail_job_now(public.ingestion_jobs, text) from public, anon, authenticated;
grant execute on function private.fail_job_now(public.ingestion_jobs, text) to service_role;

-- Returns the job's unfinished run, so a later request can carry on where
-- the last one stopped. Returns no row when indexing hasn't started.
create function public.ingest_indexing_state(p_job_id uuid, p_lease_id uuid)
returns table (run_id uuid, section_count integer, sections_saved integer, sections_embedded integer)
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs := private.leased_job(p_job_id, p_lease_id);
begin
  if v_job.id is null then
    return;
  end if;

  return query
  select r.id, r.section_count,
    (select count(*)::integer from public.document_chunks as c where c.run_id = r.id),
    r.sections_embedded
  from public.indexing_runs as r
  where r.job_id = v_job.id and r.status = 'building'
  order by r.started_at desc
  limit 1;
end;
$$;

-- Starts indexing a checked file. In one transaction: spots a duplicate,
-- checks every section limit, and opens a new run.
-- Returns {"outcome": "started", "run_id": ...}, {"outcome": "duplicate"},
-- {"outcome": "failed", "error_code": ...} or {"outcome": "stale"}.
create function public.ingest_begin_indexing(
  p_job_id uuid,
  p_lease_id uuid,
  p_content_sha256 text,
  p_size_bytes bigint,
  p_embedding_model text,
  p_section_count integer,
  p_page_count integer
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
    set status = 'failed', error_code = 'duplicate', duplicate_of = v_original,
        content_sha256 = p_content_sha256, size_bytes = p_size_bytes,
        index_progress_done = null, index_progress_total = null
    where id = v_job.document_id;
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

  insert into public.indexing_runs (workspace_id, document_id, job_id, embedding_model, section_count, page_count)
  values (v_job.workspace_id, v_job.document_id, v_job.id, p_embedding_model, p_section_count, p_page_count)
  returning id into v_run_id;

  update public.documents
  set content_sha256 = p_content_sha256, size_bytes = p_size_bytes,
      index_progress_done = 0, index_progress_total = p_section_count
  where id = v_job.document_id;

  return jsonb_build_object('outcome', 'started', 'run_id', v_run_id);
end;
$$;

-- Saves a batch of sections, embeddings still empty. Saving the same batch
-- twice changes nothing: ordinals are unique within a run.
-- Returns how many sections the run has now, or null when the lease is stale.
create function public.ingest_add_sections(p_job_id uuid, p_lease_id uuid, p_run_id uuid, p_sections jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs := private.leased_job(p_job_id, p_lease_id);
  v_run public.indexing_runs;
begin
  if v_job.id is null then
    return null;
  end if;

  select * into v_run from public.indexing_runs as r
  where r.id = p_run_id and r.job_id = v_job.id and r.status = 'building';

  if v_run.id is null then
    return null;
  end if;

  insert into public.document_chunks
    (workspace_id, document_id, run_id, ordinal, heading, content, page_start, page_end, token_count)
  select v_run.workspace_id, v_run.document_id, v_run.id,
    (s ->> 'ordinal')::integer,
    coalesce(s ->> 'heading', ''),
    s ->> 'content',
    (s ->> 'page_start')::integer,
    (s ->> 'page_end')::integer,
    (s ->> 'token_count')::integer
  from jsonb_array_elements(p_sections) as s
  where (s ->> 'ordinal')::integer < v_run.section_count
  on conflict (run_id, ordinal) do nothing;

  return (select count(*)::integer from public.document_chunks as c where c.run_id = v_run.id);
end;
$$;

-- Hands out sections still waiting for an embedding, in document order.
create function public.ingest_pending_sections(p_job_id uuid, p_lease_id uuid, p_run_id uuid, p_limit integer)
returns table (ordinal integer, heading text, content text)
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs := private.leased_job(p_job_id, p_lease_id);
begin
  if v_job.id is null then
    return;
  end if;

  return query
  select c.ordinal, c.heading, c.content
  from public.document_chunks as c
  join public.indexing_runs as r on r.id = c.run_id
  where c.run_id = p_run_id and r.job_id = v_job.id and c.embedding is null
  order by c.ordinal
  limit least(greatest(p_limit, 0), 500);
end;
$$;

-- Saves a batch of embeddings ([{"ordinal": 0, "embedding": [...]}, ...])
-- and updates the progress people see. Returns how many sections of the run
-- have an embedding now, or null when the lease is stale.
create function public.ingest_save_embeddings(p_job_id uuid, p_lease_id uuid, p_run_id uuid, p_embeddings jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs := private.leased_job(p_job_id, p_lease_id);
  v_run public.indexing_runs;
  v_done integer;
begin
  if v_job.id is null then
    return null;
  end if;

  select * into v_run from public.indexing_runs as r
  where r.id = p_run_id and r.job_id = v_job.id and r.status = 'building'
  for update;

  if v_run.id is null then
    return null;
  end if;

  update public.document_chunks as c
  set embedding = (e ->> 'embedding')::extensions.halfvec(384)
  from jsonb_array_elements(p_embeddings) as e
  where c.run_id = v_run.id
    and c.ordinal = (e ->> 'ordinal')::integer
    and c.embedding is null;

  select count(*)::integer into v_done
  from public.document_chunks as c
  where c.run_id = v_run.id and c.embedding is not null;

  update public.indexing_runs set sections_embedded = v_done where id = v_run.id;
  update public.documents set index_progress_done = v_done where id = v_run.document_id;

  return v_done;
end;
$$;

-- Adds CPU time spent on a job to its run and to this month's total. Called
-- once per request, whatever the outcome, so a lease isn't needed.
create function public.ingest_record_cpu(p_job_id uuid, p_cpu_ms bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_cpu_ms is null or p_cpu_ms <= 0 then
    return;
  end if;

  update public.indexing_runs as r
  set cpu_ms = r.cpu_ms + p_cpu_ms
  where r.id = (
    select r2.id from public.indexing_runs as r2
    where r2.job_id = p_job_id
    order by r2.started_at desc
    limit 1
  );

  insert into private.indexing_cpu_months (month, cpu_ms)
  values (date_trunc('month', now() at time zone 'utc')::date, p_cpu_ms)
  on conflict (month) do update set cpu_ms = private.indexing_cpu_months.cpu_ms + excluded.cpu_ms;
end;
$$;

-- More sections are waiting: put the job back so another request carries on,
-- and ring the doorbell for it now instead of waiting for the minute sweep.
-- A batch that saved progress resets the attempt count: attempts count
-- failures in a row. Returns 'continuing' or 'stale'.
create function public.ingest_continue_later(p_job_id uuid, p_lease_id uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs := private.leased_job(p_job_id, p_lease_id);
begin
  if v_job.id is null then
    return 'stale';
  end if;

  -- The trigger ingestion_jobs_ring_when_continued rings the doorbell.
  update public.ingestion_jobs
  set status = 'queued', lease_id = null, locked_until = null, attempts = 0, run_after = now()
  where id = v_job.id;

  return 'continuing';
end;
$$;

-- Every section has its embedding: switch the document over to this run in
-- one transaction and delete the sections it replaces.
-- Returns 'ready', 'duplicate', 'incomplete' or 'stale'.
create function public.ingest_finish_indexing(p_job_id uuid, p_lease_id uuid, p_run_id uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_job public.ingestion_jobs := private.leased_job(p_job_id, p_lease_id);
  v_run public.indexing_runs;
  v_document public.documents;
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

  select d.id into v_original
  from public.documents as d
  where d.workspace_id = v_job.workspace_id
    and d.status = 'ready'
    and d.content_sha256 = v_document.content_sha256
    and d.id <> v_document.id
  order by d.created_at
  limit 1;

  update public.ingestion_jobs
  set status = 'succeeded', lease_id = null, locked_until = null, finished_at = now()
  where id = v_job.id;

  if v_original is not null then
    delete from public.indexing_runs where id = v_run.id;
    update public.documents
    set status = 'failed', error_code = 'duplicate', duplicate_of = v_original,
        index_progress_done = null, index_progress_total = null
    where id = v_document.id;
    return 'duplicate';
  end if;

  update public.indexing_runs set status = 'active', finished_at = now() where id = v_run.id;

  update public.documents
  set status = 'ready', error_code = null,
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

-- Stage 2's failure handling, plus the new file problems, and a failed job's
-- unfinished run is removed so its sections don't linger.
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
    'no_text', 'encrypted_pdf', 'unreadable_pdf'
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

-- Stage 2's housekeeping, plus removing the unfinished runs of jobs that ran
-- out of attempts, and forgetting searches older than a day.
create or replace function public.ingest_housekeeping()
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
    returning j.id, j.document_id
  ),
  dropped_runs as (
    delete from public.indexing_runs as r
    using exhausted as e
    where r.job_id = e.id and r.status = 'building'
  ),
  failed_documents as (
    update public.documents as d
    set status = 'failed', error_code = 'processing_failed',
        index_progress_done = null, index_progress_total = null
    from exhausted as e
    where d.id = e.document_id
    returning 1
  )
  select count(*) into v_exhausted from failed_documents;

  delete from private.upload_starts where created_at < now() - interval '1 day';
  delete from private.search_events where created_at < now() - interval '1 day';

  return jsonb_build_object('expired_uploads', v_expired, 'exhausted_jobs', v_exhausted);
end;
$$;

-- Indexing now ends through ingest_finish_indexing, which needs every
-- section in place. The Stage 2 shortcut that marked a file Ready goes.
drop function public.ingest_complete_job(uuid, uuid, text, bigint);

revoke all on function public.ingest_indexing_state(uuid, uuid) from public, anon, authenticated;
revoke all on function public.ingest_begin_indexing(uuid, uuid, text, bigint, text, integer, integer)
  from public, anon, authenticated;
revoke all on function public.ingest_add_sections(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.ingest_pending_sections(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.ingest_save_embeddings(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.ingest_record_cpu(uuid, bigint) from public, anon, authenticated;
revoke all on function public.ingest_continue_later(uuid, uuid) from public, anon, authenticated;
revoke all on function public.ingest_finish_indexing(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.ingest_indexing_state(uuid, uuid) to service_role;
grant execute on function public.ingest_begin_indexing(uuid, uuid, text, bigint, text, integer, integer) to service_role;
grant execute on function public.ingest_add_sections(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.ingest_pending_sections(uuid, uuid, uuid, integer) to service_role;
grant execute on function public.ingest_save_embeddings(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.ingest_record_cpu(uuid, bigint) to service_role;
grant execute on function public.ingest_continue_later(uuid, uuid) to service_role;
grant execute on function public.ingest_finish_indexing(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 8. Usage for the Documents page, now with sections
-- ---------------------------------------------------------------------------

drop function public.document_usage(uuid);

create function public.document_usage(p_workspace_id uuid)
returns table (
  document_count integer,
  total_bytes bigint,
  section_count integer,
  max_documents integer,
  max_total_bytes bigint,
  max_sections integer,
  max_uploads_per_hour integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    count(d.id)::integer,
    coalesce(sum(d.size_bytes), 0)::bigint,
    coalesce(sum(d.section_count) filter (where d.active_run_id is not null), 0)::integer,
    l.max_documents,
    l.max_total_bytes,
    r.max_sections,
    l.max_uploads_per_hour
  from public.workspaces as w
  cross join lateral private.plan_limits(w.plan) as l
  cross join lateral private.retrieval_limits(w.plan) as r
  left join public.documents as d on d.workspace_id = w.id
  where w.id = p_workspace_id
    and w.id in (select private.my_workspace_ids())
  group by l.max_documents, l.max_total_bytes, r.max_sections, l.max_uploads_per_hour;
$$;

comment on function public.document_usage(uuid) is
  'Documents, storage and sections used and allowed in a workspace. Members only; returns no row for anyone else.';
revoke all on function public.document_usage(uuid) from public, anon, service_role;
grant execute on function public.document_usage(uuid) to authenticated;
