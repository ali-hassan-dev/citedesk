-- Stage 3: hybrid search over a workspace's sections.
--
-- search_chunks() runs two searches and merges them:
--   * meaning: the nearest embeddings, by cosine distance (pgvector, HNSW);
--   * keywords: Postgres full-text search, where a section matching more of
--     the question's words ranks higher.
-- Each search returns its top 40 candidates. Reciprocal rank fusion (RRF)
-- merges the two lists: a section near the top of either list rises.
--
-- The chat (Stage 4) and the MCP server (Stage 9) both call this function.
-- It runs with the caller's rights ("security invoker"), so RLS decides
-- which sections a user can see.

-- ---------------------------------------------------------------------------
-- 1. The searches-per-hour limit (private.search_events is in the previous migration)
-- ---------------------------------------------------------------------------

-- Counts one search for the signed-in user, or raises when they've used
-- their hourly allowance. Searches by the service itself aren't counted.
create function private.note_search(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_max integer;
begin
  if v_user_id is null then
    return;
  end if;

  select l.max_searches_per_hour into v_max
  from public.workspaces as w
  cross join lateral private.retrieval_limits(w.plan) as l
  where w.id = p_workspace_id;

  if (
    select count(*) from private.search_events as e
    where e.user_id = v_user_id and e.created_at > now() - interval '1 hour'
  ) >= coalesce(v_max, 0) then
    raise exception 'You can run % searches an hour. Try again later.', coalesce(v_max, 0)
      using errcode = 'P0001', hint = 'quota_searches';
  end if;

  insert into private.search_events (user_id) values (v_user_id);
end;
$$;

revoke all on function private.note_search(uuid) from public, anon, service_role;
grant execute on function private.note_search(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. The search itself
-- ---------------------------------------------------------------------------

-- Every knob, for the retrieval eval to compare settings. The app calls
-- public.search_chunks(), which uses the defaults chosen by that eval.
--
-- With HNSW, Postgres filters rows after the index scan, and the scan stops
-- after hnsw.ef_search rows. A small workspace next to a big one could then
-- get fewer results than asked for. hnsw.iterative_scan = strict_order makes
-- the scan carry on until it has enough rows, in exact distance order.
create function private.search_chunks_core(
  p_workspace_id uuid,
  p_query_embedding extensions.halfvec(384),
  p_query_text text,
  p_k integer,
  p_embedding_model text,
  p_candidates integer default 40,
  p_rrf_k integer default 60,
  p_match_all_words boolean default false
)
returns table (
  chunk_id bigint,
  document_id uuid,
  document_name text,
  heading text,
  content text,
  page_start integer,
  page_end integer,
  snippet text,
  rrf_score double precision,
  similarity double precision,
  keyword_rank double precision
)
language sql
stable
set search_path = ''
set hnsw.ef_search = 100
set hnsw.iterative_scan = strict_order
as $$
  with
  query as (
    select case
      when p_query_text is null or btrim(p_query_text) = '' then null
      when p_match_all_words then plainto_tsquery('english'::regconfig, p_query_text)
      -- plainto_tsquery joins the words with AND ("&"). A whole question
      -- almost never matches every word, so join them with OR ("|") and let
      -- the ranking favour sections that match more of them.
      else replace(plainto_tsquery('english'::regconfig, p_query_text)::text, ' & ', ' | ')::tsquery
    end as tsq
  ),
  -- The live run of each document, from the current model only.
  live_runs as (
    select coalesce(array_agg(d.active_run_id), '{}') as ids
    from public.documents as d
    where d.workspace_id = p_workspace_id
      and d.active_run_id is not null
      and d.indexed_model = p_embedding_model
  ),
  meaning as (
    select m.id, m.distance, row_number() over (order by m.distance, m.id) as rank
    from (
      select c.id, c.embedding operator(extensions.<=>) p_query_embedding as distance
      from public.document_chunks as c
      where p_query_embedding is not null
        and c.workspace_id = p_workspace_id
        and c.run_id = any ((select r.ids from live_runs as r)::uuid[])
      order by c.embedding operator(extensions.<=>) p_query_embedding
      limit p_candidates
    ) as m
  ),
  keywords as (
    select k.id, k.krank, row_number() over (order by k.krank desc, k.id) as rank
    from (
      -- Normalization 32 turns the rank into rank / (rank + 1): the same
      -- order, but always between 0 and 1, like the meaning score.
      select c.id, ts_rank_cd(c.fts, q.tsq, 32) as krank
      from public.document_chunks as c
      cross join query as q
      where q.tsq is not null
        and c.workspace_id = p_workspace_id
        and c.run_id = any ((select r.ids from live_runs as r)::uuid[])
        and c.fts @@ q.tsq
      order by krank desc, c.id
      limit p_candidates
    ) as k
  ),
  fused as (
    select coalesce(m.id, k.id) as id,
      coalesce(1.0 / (p_rrf_k + m.rank), 0) + coalesce(1.0 / (p_rrf_k + k.rank), 0) as rrf,
      1 - m.distance as similarity,
      k.krank
    from meaning as m
    full outer join keywords as k on k.id = m.id
  )
  select
    c.id,
    c.document_id,
    d.name,
    c.heading,
    c.content,
    c.page_start,
    c.page_end,
    -- Matched words sit between U+E000 and U+E001, two private-use
    -- characters that never appear in extracted text. The web page turns
    -- them into highlights without ever rendering HTML from the database.
    case
      when q.tsq is null then left(c.content, 240)
      else ts_headline(
        'english'::regconfig, c.content, q.tsq,
        'StartSel=' || chr(57344) || ', StopSel=' || chr(57345)
          || ', MaxWords=40, MinWords=15, MaxFragments=2, FragmentDelimiter=" ... "'
      )
    end,
    f.rrf::double precision,
    f.similarity::double precision,
    f.krank::double precision
  from fused as f
  join public.document_chunks as c on c.id = f.id
  join public.documents as d on d.id = c.document_id
  cross join query as q
  order by f.rrf desc, c.id
  limit p_k;
$$;

revoke all on function private.search_chunks_core(uuid, extensions.halfvec, text, integer, text, integer, integer, boolean)
  from public, anon;
grant execute on function private.search_chunks_core(uuid, extensions.halfvec, text, integer, text, integer, integer, boolean)
  to authenticated, service_role;

-- The search the app uses. Give the question's embedding, its text, or both:
-- with only one, that search alone decides the order.
create function public.search_chunks(
  p_workspace_id uuid,
  p_query_embedding extensions.halfvec(384),
  p_query_text text,
  p_k integer default 5
)
returns table (
  chunk_id bigint,
  document_id uuid,
  document_name text,
  heading text,
  content text,
  page_start integer,
  page_end integer,
  snippet text,
  rrf_score double precision,
  similarity double precision,
  keyword_rank double precision
)
language plpgsql
volatile
set search_path = ''
as $$
begin
  if p_query_text is not null and char_length(p_query_text) > 500 then
    raise exception 'A search can be at most 500 characters.' using errcode = '22023';
  end if;

  if p_k is null or p_k not between 1 and 20 then
    raise exception 'Ask for 1 to 20 results.' using errcode = '22023';
  end if;

  if p_query_embedding is null and (p_query_text is null or btrim(p_query_text) = '') then
    raise exception 'A search needs a question.' using errcode = '22023';
  end if;

  if (select auth.uid()) is not null then
    if p_workspace_id not in (select private.my_workspace_ids()) then
      raise exception 'Workspace not found.' using errcode = 'P0001', hint = 'workspace_not_found';
    end if;
    perform private.note_search(p_workspace_id);
  end if;

  return query
  select * from private.search_chunks_core(
    p_workspace_id, p_query_embedding, p_query_text, p_k, private.current_embedding_model()
  );
end;
$$;

comment on function public.search_chunks(uuid, extensions.halfvec, text, integer) is
  'Hybrid search (meaning plus keywords, merged with RRF) over one workspace''s sections.';

revoke all on function public.search_chunks(uuid, extensions.halfvec, text, integer) from public, anon;
grant execute on function public.search_chunks(uuid, extensions.halfvec, text, integer) to authenticated, service_role;
grant execute on function private.current_embedding_model() to authenticated, service_role;

