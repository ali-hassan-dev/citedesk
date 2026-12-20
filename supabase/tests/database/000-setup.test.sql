-- Test helpers shared by every pgTAP file in this folder.
--
-- pg_prove runs the files in alphabetical order, so this one runs first. It
-- is the only file that is not wrapped in begin/rollback: the helpers must
-- stay in place for the files that follow. They live in a "tests" schema
-- that exists only in the local and CI test databases, never in production.

create extension if not exists pgtap with schema extensions;

create schema if not exists tests;
grant usage on schema tests to anon, authenticated;

-- Readable names for the fixed ids used in the tests, so a test can say
-- tests.id('workspace_b') instead of a long uuid.
create or replace function tests.id(p_name text)
returns uuid
language plpgsql
immutable
as $$
begin
  return case p_name
    when 'ava' then 'aaaaaaaa-0000-4000-8000-000000000001'
    when 'cal' then 'aaaaaaaa-0000-4000-8000-000000000002'
    when 'dee' then 'aaaaaaaa-0000-4000-8000-000000000003'
    when 'ben' then 'bbbbbbbb-0000-4000-8000-000000000001'
    when 'nia' then 'cccccccc-0000-4000-8000-000000000001'
    when 'wes' then 'cccccccc-0000-4000-8000-000000000002'
    when 'workspace_a' then 'aaaaaaaa-0000-4000-8000-0000000000aa'
    when 'workspace_b' then 'bbbbbbbb-0000-4000-8000-0000000000bb'
  end::uuid;
end;
$$;

-- Creates a confirmed user (the sign-up trigger also creates their profile)
-- and returns the new user's id.
create or replace function tests.create_user(
  p_email text,
  p_full_name text default null,
  p_id uuid default gen_random_uuid()
)
returns uuid
language plpgsql
as $$
begin
  insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, raw_user_meta_data)
  values (
    p_id,
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    p_email,
    now(),
    jsonb_build_object('full_name', coalesce(p_full_name, split_part(p_email, '@', 1)))
  );
  return p_id;
end;
$$;

-- The standard fixture used by the isolation tests:
--
--   Workspace A "Alpine Supply": Ava (owner), Cal (admin), Dee (agent),
--                                    plus a pending invite for new@example.test
--   Workspace B "Bayside Books":      Ben (owner),
--                                    plus a pending invite for friend@example.test
--
-- Rows are inserted as the database owner, which bypasses RLS.
create or replace function tests.seed_two_workspaces()
returns void
language plpgsql
as $$
begin
  perform tests.create_user('ava@example.test', 'Ava Reed', tests.id('ava'));
  perform tests.create_user('cal@example.test', 'Cal Ortiz', tests.id('cal'));
  perform tests.create_user('dee@example.test', 'Dee Park', tests.id('dee'));
  perform tests.create_user('ben@example.test', 'Ben Cole', tests.id('ben'));

  insert into public.workspaces (id, name, slug, created_by) values
    (tests.id('workspace_a'), 'Alpine Supply', 'alpine-supply', tests.id('ava')),
    (tests.id('workspace_b'), 'Bayside Books', 'bayside-books', tests.id('ben'));

  insert into public.workspace_members (workspace_id, user_id, role) values
    (tests.id('workspace_a'), tests.id('ava'), 'owner'),
    (tests.id('workspace_a'), tests.id('cal'), 'admin'),
    (tests.id('workspace_a'), tests.id('dee'), 'agent'),
    (tests.id('workspace_b'), tests.id('ben'), 'owner');

  insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by) values
    (tests.id('workspace_a'), 'new@example.test', 'agent', tests.token_hash('token-for-a'), tests.id('ava')),
    (tests.id('workspace_b'), 'friend@example.test', 'agent', tests.token_hash('token-for-b'), tests.id('ben'));
end;
$$;

-- Same hashing as the app: lowercase hex SHA-256 of the token.
create or replace function tests.token_hash(p_token text)
returns text
language sql
immutable
as $$
  select encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
$$;

-- Acts as a logged-in user for the rest of the transaction: switches to the
-- "authenticated" role and sets the same JWT claims Supabase would set, so
-- auth.uid() and RLS behave exactly as they do for a real request.
create or replace function tests.authenticate_as(p_user_id uuid)
returns void
language plpgsql
as $$
declare
  v_email text;
begin
  -- Read the email as the database owner first, in case we are currently
  -- acting as another user who can't see auth.users.
  perform set_config('role', 'postgres', true);
  select u.email into v_email from auth.users as u where u.id = p_user_id;

  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', p_user_id, 'role', 'authenticated', 'email', v_email)::text,
    true
  );
  perform set_config('role', 'authenticated', true);
end;
$$;

-- Acts as a visitor who is not logged in.
create or replace function tests.authenticate_as_anon()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  perform set_config('role', 'anon', true);
end;
$$;

-- Goes back to the database owner, who bypasses RLS. Used to set up data and
-- to check what really happened after an attempt as another user.
create or replace function tests.clear_authentication()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'postgres', true);
end;
$$;

-- Runs an INSERT, UPDATE or DELETE as the current role and returns how many
-- rows it changed. RLS hides other workspaces' rows instead of raising an
-- error, so "0 rows changed" is how a blocked update or delete shows up.
create or replace function tests.rows_changed(p_sql text)
returns bigint
language plpgsql
as $$
declare
  v_count bigint;
begin
  execute p_sql;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Act as the Python ingest service, which uses the service_role.
create or replace function tests.authenticate_as_service()
returns void
language plpgsql
as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('role', 'service_role', true);
end;
$$;

-- Pretend a file arrived in Storage, the way the Storage API would record it.
create or replace function tests.store_fake_file(p_path text, p_size bigint, p_bucket text default 'documents')
returns void
language sql
as $$
  insert into storage.objects (bucket_id, name, metadata)
  values (p_bucket, p_path, jsonb_build_object('size', p_size, 'mimetype', 'application/octet-stream'));
$$;

-- Start an upload as a user and return the new document id, then switch
-- back to postgres. Keeps the Stage 2 tests short.
create or replace function tests.start_upload(
  p_user uuid,
  p_workspace uuid,
  p_name text default 'Returns policy.pdf',
  p_extension text default 'pdf',
  p_size bigint default 1000
)
returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  perform tests.authenticate_as(p_user);
  select s.document_id into v_id
  from public.start_document_upload(
    p_workspace, p_name, p_extension,
    case p_extension when 'pdf' then 'application/pdf' when 'md' then 'text/markdown' else 'text/plain' end,
    p_size
  ) as s;
  perform tests.clear_authentication();
  return v_id;
end;
$$;

-- Start an upload, pretend the file arrived, queue it, and return the job id.
create or replace function tests.upload_and_queue(p_user uuid, p_workspace uuid, p_size bigint default 1000)
returns uuid
language plpgsql
as $$
declare
  v_document uuid;
  v_job uuid;
begin
  v_document := tests.start_upload(p_user, p_workspace, 'Shipping guide.pdf', 'pdf', p_size);
  perform tests.store_fake_file(
    (select d.storage_path from public.documents as d where d.id = v_document), p_size
  );
  perform tests.authenticate_as(p_user);
  v_job := public.queue_document(v_document);
  perform tests.clear_authentication();
  return v_job;
end;
$$;

-- A unit-length embedding for search tests, with a similarity you can
-- predict: it points along axis p_a, turned towards axis p_b by p_turn
-- radians. Two embeddings on different axes are unrelated (cosine
-- similarity 0); a small turn keeps one close to its axis (cosine = cos(turn)).
create or replace function tests.embedding(p_a integer, p_b integer default null, p_turn float8 default 0)
returns extensions.halfvec
language sql
immutable
as $$
  select array(
    select case when i = p_a then cos(p_turn) when i = p_b then sin(p_turn) else 0 end
    from generate_series(0, 383) as i
  )::real[]::extensions.vector(384)::extensions.halfvec(384);
$$;

-- Runs an already claimed job through indexing the way the service does:
-- begin, save the sections, save their embeddings, finish. Each section in
-- p_sections is {"content": ..., "heading": ..., "axis": 0, "toward": 1,
-- "turn": 0.1}. Returns the outcome: "ready", "duplicate", "stale", or the
-- failure's error code.
create or replace function tests.finish_claim(
  p_job_id uuid,
  p_lease_id uuid,
  p_content_sha256 text,
  p_sections jsonb default '[{"content": "Standard shipping takes 3 to 5 working days.", "axis": 0}]',
  p_model text default null
)
returns text
language plpgsql
as $$
declare
  v_begin jsonb;
  v_run uuid;
  v_result text;
begin
  perform tests.authenticate_as_service();
  v_begin := public.ingest_begin_indexing(
    p_job_id, p_lease_id, p_content_sha256, 1000,
    coalesce(p_model, private.current_embedding_model()), jsonb_array_length(p_sections), null
  );
  if v_begin ->> 'outcome' <> 'started' then
    perform tests.clear_authentication();
    return coalesce(v_begin ->> 'error_code', v_begin ->> 'outcome');
  end if;
  v_run := (v_begin ->> 'run_id')::uuid;

  perform public.ingest_add_sections(p_job_id, p_lease_id, v_run, (
    select jsonb_agg(jsonb_build_object(
      'ordinal', t.i - 1,
      'heading', coalesce(t.s ->> 'heading', ''),
      'content', t.s ->> 'content',
      'token_count', 20
    ))
    from jsonb_array_elements(p_sections) with ordinality as t (s, i)
  ));

  perform public.ingest_save_embeddings(p_job_id, p_lease_id, v_run, (
    select jsonb_agg(jsonb_build_object(
      'ordinal', t.i - 1,
      'embedding', tests.embedding(
        coalesce((t.s ->> 'axis')::integer, 0), (t.s ->> 'toward')::integer, coalesce((t.s ->> 'turn')::float8, 0)
      )::text
    ))
    from jsonb_array_elements(p_sections) with ordinality as t (s, i)
  ));

  v_result := public.ingest_finish_indexing(p_job_id, p_lease_id, v_run);
  perform tests.clear_authentication();
  return v_result;
end;
$$;

-- Claims a job and indexes it with the given sections. Returns the outcome.
create or replace function tests.index_job(
  p_job_id uuid,
  p_content_sha256 text,
  p_sections jsonb default '[{"content": "Standard shipping takes 3 to 5 working days.", "axis": 0}]',
  p_model text default null
)
returns text
language plpgsql
as $$
declare
  v_claim record;
begin
  perform tests.authenticate_as_service();
  select * into v_claim from public.ingest_claim_job(p_job_id);
  perform tests.clear_authentication();
  if v_claim.job_id is null then
    return 'not_claimed';
  end if;
  return tests.finish_claim(v_claim.job_id, v_claim.lease_id, p_content_sha256, p_sections, p_model);
end;
$$;

-- Uploads a document as p_user, indexes it with the given sections, and
-- returns the document id.
create or replace function tests.ready_document(
  p_user uuid,
  p_workspace uuid,
  p_sections jsonb default '[{"content": "Standard shipping takes 3 to 5 working days.", "axis": 0}]',
  p_model text default null
)
returns uuid
language plpgsql
as $$
declare
  v_job uuid := tests.upload_and_queue(p_user, p_workspace);
  v_outcome text := tests.index_job(v_job, encode(extensions.gen_random_bytes(32), 'hex'), p_sections, p_model);
begin
  if v_outcome <> 'ready' then
    raise exception 'Indexing the test document ended with %', v_outcome;
  end if;
  return (select j.document_id from public.ingestion_jobs as j where j.id = v_job);
end;
$$;

grant execute on all functions in schema tests to anon, authenticated, service_role;
grant usage on schema tests to service_role;

select plan(1);
select pass('test helpers are installed');
select * from finish();
