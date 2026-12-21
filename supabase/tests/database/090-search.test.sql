-- Search: meaning, exact terms and the merge, the keyword fallback, who can
-- search what, the input checks, the searches-per-hour limit, and which runs
-- search uses.
-- Workspace A: Ava (owner), Cal (admin), Dee (agent). Workspace B: Ben (owner).
--
-- tests.embedding(a, b, turn) points along axis a, turned towards axis b, so
-- every similarity here is known in advance: cos(turn) to its own axis,
-- sin(turn) to the other, 0 to the rest.

begin;
select plan(42);

select tests.seed_two_workspaces();

create temporary table ids (name text primary key, id uuid) on commit drop;
grant all on ids to authenticated, service_role;
create temporary table counts (name text primary key, n bigint) on commit drop;

insert into ids values ('guide', tests.ready_document(tests.id('ava'), tests.id('workspace_a'), $$[
  {"heading": "Shipping", "content": "Standard shipping takes 3 to 5 working days.", "axis": 0},
  {"heading": "Returns", "content": "You can return unused items within 30 days for a full refund. Send form RT-100.", "axis": 1},
  {"heading": "Tents", "content": "Waterproof and easy to pitch in ten minutes.", "axis": 2},
  {"heading": "Repairs", "content": "Bring any tent to our shop and we fix small tears for free.", "axis": 3}
]$$));
insert into ids values ('bayside', tests.ready_document(tests.id('ben'), tests.id('workspace_b'),
  '[{"heading": "Shipping", "content": "Bayside shipping takes 2 days.", "axis": 0}]'));

-- Runs a search as the current user and returns the headings in order.
create function pg_temp.headings(p_embedding extensions.halfvec, p_text text, p_k integer default 5)
returns text[]
language sql
as $$
  select coalesce(array_agg(s.heading order by s.rrf_score desc, s.chunk_id), '{}')
  from public.search_chunks(tests.id('workspace_a'), p_embedding, p_text, p_k) as s;
$$;
grant execute on function pg_temp.headings(extensions.halfvec, text, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Meaning search
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));

select is(
  (pg_temp.headings(tests.embedding(1, 0, 0.1), null))[1],
  'Returns',
  'a meaning search puts the closest section first'
);

select ok(
  (select abs(s.similarity - cos(0.1)) < 0.01 and s.keyword_rank is null
   from public.search_chunks(tests.id('workspace_a'), tests.embedding(1, 0, 0.1), null) as s
   order by s.rrf_score desc limit 1),
  'it reports the cosine similarity, and no keyword rank'
);

select is(
  (select count(*) from public.search_chunks(tests.id('workspace_a'), tests.embedding(0), null) as s
   where s.document_id = (select id from ids where name = 'bayside')),
  0::bigint,
  'it never returns another workspace''s section, however close'
);

select is(
  cardinality(pg_temp.headings(tests.embedding(0), null, 2)),
  2,
  'it returns at most the number of results asked for'
);

-- ---------------------------------------------------------------------------
-- Keyword search, the fallback when there is no embedding (the model is down)
-- ---------------------------------------------------------------------------

select is(
  pg_temp.headings(null, 'refund'),
  array['Returns'],
  'a keyword search finds the section with the word'
);

select ok(
  (select s.similarity is null and s.keyword_rank > 0 and s.keyword_rank < 1
   from public.search_chunks(tests.id('workspace_a'), null, 'refund') as s),
  'it reports a keyword rank between 0 and 1, and no similarity'
);

select ok(
  (select s.snippet like '%' || chr(57344) || 'refund' || chr(57345) || '%'
   from public.search_chunks(tests.id('workspace_a'), null, 'refund') as s),
  'the matched word is marked in the snippet'
);

select is(
  pg_temp.headings(null, 'returning'),
  array['Returns'],
  'other forms of a word match too'
);

select is(
  pg_temp.headings(null, 'tent'),
  array['Tents', 'Repairs'],
  'a word in a heading counts more than the same word in the text'
);

select is(
  pg_temp.headings(null, 'shipping refund'),
  array['Shipping', 'Returns'],
  'a section needs only some of the question''s words'
);

select is(
  pg_temp.headings(null, 'the and of'),
  '{}'::text[],
  'a question of only common words finds nothing, without an error'
);

select tests.clear_authentication();

select is(
  (select count(*) from private.search_chunks_core(
     tests.id('workspace_a'), null, 'shipping refund', 5, private.current_embedding_model(), p_keywords => 'all_words'
   )),
  0::bigint,
  'matching every word (the eval''s comparison) would miss both'
);

-- ---------------------------------------------------------------------------
-- Exact terms: the codes, numbers and quoted phrases in a question
-- ---------------------------------------------------------------------------

select is(
  private.exact_terms_query('Is part RB2-PL-03 in stock?')::text,
  plainto_tsquery('simple', 'RB2-PL-03')::text,
  'part numbers are exact terms'
);
select is(
  private.exact_terms_query('Where is order 204918?')::text,
  '''204918''',
  'long numbers are exact terms'
);
select is(
  private.exact_terms_query('Can I return it after 30 days?'),
  null,
  'short numbers are not: they are in almost every section'
);
select is(
  private.exact_terms_query('How do I get an RMA?')::text,
  '''rma''',
  'codes in capitals are exact terms'
);
select is(
  private.exact_terms_query('WHERE IS MY ORDER'),
  null,
  'a question written all in capitals has no codes'
);
select is(
  private.exact_terms_query('How do "Trail Points" work?')::text,
  phraseto_tsquery('simple', 'Trail Points')::text,
  'quoted phrases are matched as phrases'
);
select is(
  private.exact_terms_query('How long does shipping take?'),
  null,
  'ordinary words are not exact terms'
);

-- ---------------------------------------------------------------------------
-- Both together
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));

-- The question means "shipping" (meaning rank 1) but names form RT-100,
-- which only Returns contains (meaning rank 2, exact-term rank 1).
select is(
  (pg_temp.headings(tests.embedding(0, 1, 0.3), 'Where do I send form RT-100?'))[1:2],
  array['Returns', 'Shipping'],
  'a section with the question''s exact term rises above a closer one without it'
);

select ok(
  (select abs(s.rrf_score - (1.0 / 62 + 0.5 / 61)) < 1e-9
   from public.search_chunks(tests.id('workspace_a'), tests.embedding(0, 1, 0.3), 'Where do I send form RT-100?') as s
   where s.heading = 'Returns'),
  'its score is 1 / (60 + meaning rank) plus half of 1 / (60 + exact-term rank)'
);

-- Ordinary words pulled up wrong sections in the retrieval eval, so with an
-- embedding they don't count: "refund" doesn't lift Returns here.
select is(
  (select array_agg(s.heading order by s.rrf_score desc, s.chunk_id)
   from public.search_chunks(tests.id('workspace_a'), tests.embedding(0, 1, 0.3), 'refund') as s
   where s.keyword_rank is null),
  array['Shipping', 'Returns', 'Tents', 'Repairs'],
  'with an embedding, ordinary words leave the meaning order alone'
);

select ok(
  (select s.snippet = s.content
   from public.search_chunks(tests.id('workspace_a'), tests.embedding(0), null) as s
   order by s.rrf_score desc limit 1),
  'without words to mark, the snippet is the start of the section'
);

-- ---------------------------------------------------------------------------
-- Input checks
-- ---------------------------------------------------------------------------

select throws_ok(
  format($$ select * from public.search_chunks(%L, null, %L) $$, tests.id('workspace_a'), repeat('a', 501)),
  '22023', 'A search can be at most 500 characters.',
  'questions are at most 500 characters'
);
select throws_ok(
  format($$ select * from public.search_chunks(%L, null, 'tent', 0) $$, tests.id('workspace_a')),
  '22023', 'Ask for 1 to 20 results.',
  'at least one result must be asked for'
);
select throws_ok(
  format($$ select * from public.search_chunks(%L, null, 'tent', 21) $$, tests.id('workspace_a')),
  '22023', 'Ask for 1 to 20 results.',
  'and at most 20'
);
select throws_ok(
  format($$ select * from public.search_chunks(%L, null, '   ') $$, tests.id('workspace_a')),
  '22023', 'A search needs a question.',
  'an empty search is refused'
);

-- ---------------------------------------------------------------------------
-- Who can search
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('dee'));
select is(
  pg_temp.headings(null, 'refund'),
  array['Returns'],
  'agents can search'
);

select tests.authenticate_as(tests.id('ben'));
select throws_ok(
  format($$ select * from public.search_chunks(%L, null, 'refund') $$, tests.id('workspace_a')),
  'P0001', 'Workspace not found.',
  'members of another workspace can''t search this one'
);
select is(
  (select array_agg(s.document_id) from public.search_chunks(tests.id('workspace_b'), tests.embedding(0), 'shipping') as s),
  array[(select id from ids where name = 'bayside')],
  'and their own search finds only their own sections'
);

select tests.authenticate_as_anon();
select throws_ok(
  format($$ select * from public.search_chunks(%L, null, 'refund') $$, tests.id('workspace_a')),
  '42501', null,
  'visitors who are not logged in can''t search'
);

-- ---------------------------------------------------------------------------
-- The searches-per-hour limit
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
insert into counts select 'before', count(*) from private.search_events;

select tests.authenticate_as(tests.id('ava'));
select pg_temp.headings(null, 'tent');
select tests.clear_authentication();
select is(
  (select count(*) from private.search_events),
  (select c.n + 1 from counts as c where c.name = 'before'),
  'each search by a person is counted'
);

select tests.authenticate_as_service();
select is(
  (pg_temp.headings(null, 'refund'))[1],
  'Returns',
  'the service can search any workspace'
);
select tests.clear_authentication();
select is(
  (select count(*) from private.search_events),
  (select c.n + 1 from counts as c where c.name = 'before'),
  'and its searches aren''t counted'
);

insert into private.search_events (user_id)
select tests.id('dee') from generate_series(1, 59);
insert into private.search_events (user_id, created_at)
select tests.id('cal'), now() - interval '2 hours' from generate_series(1, 60);

select tests.authenticate_as(tests.id('dee'));
select throws_ok(
  format($$ select * from public.search_chunks(%L, null, 'refund') $$, tests.id('workspace_a')),
  'P0001', 'You can run 60 searches an hour. Try again later.',
  'the 61st search in an hour is refused'
);

select tests.authenticate_as(tests.id('cal'));
select is(
  pg_temp.headings(null, 'refund'),
  array['Returns'],
  'searches older than an hour don''t count'
);
select tests.clear_authentication();

-- ---------------------------------------------------------------------------
-- Which sections search uses
-- ---------------------------------------------------------------------------

-- Sections built by another model live in a different space; comparing them
-- with this model's question would give nonsense, so search leaves them out.
select tests.ready_document(
  tests.id('ava'), tests.id('workspace_a'),
  '[{"heading": "Stoves", "content": "Our stoves run on gas canisters.", "axis": 5}]',
  'test/other-model@1:fp32'
);
select tests.authenticate_as(tests.id('ava'));
select is(
  pg_temp.headings(tests.embedding(5), 'stoves'),
  array['Shipping', 'Returns', 'Tents', 'Repairs'],
  'sections from another embedding model are left out'
);

-- A re-index builds its sections next to the live ones. Until it finishes,
-- search keeps using the old ones.
insert into ids values ('reindex_job', public.reindex_document((select id from ids where name = 'guide')));
select tests.authenticate_as_service();
insert into ids
select 'lease', c.lease_id from public.ingest_claim_job((select id from ids where name = 'reindex_job')) as c;
insert into ids
select 'run', (public.ingest_begin_indexing(
  (select id from ids where name = 'reindex_job'), (select id from ids where name = 'lease'),
  repeat('f', 64), 1000, private.current_embedding_model(), 1, null
) ->> 'run_id')::uuid;
select public.ingest_add_sections(
  (select id from ids where name = 'reindex_job'), (select id from ids where name = 'lease'),
  (select id from ids where name = 'run'),
  '[{"ordinal": 0, "heading": "Shipping", "content": "Express shipping arrives tomorrow.", "token_count": 8}]'
);
select public.ingest_save_embeddings(
  (select id from ids where name = 'reindex_job'), (select id from ids where name = 'lease'),
  (select id from ids where name = 'run'),
  jsonb_build_array(jsonb_build_object('ordinal', 0, 'embedding', tests.embedding(0)::text))
);

select tests.authenticate_as(tests.id('ava'));
select is(
  pg_temp.headings(tests.embedding(0), 'express'),
  array['Shipping', 'Returns', 'Tents', 'Repairs'],
  'while a re-index is building, search uses the live sections only'
);

select tests.authenticate_as_service();
select is(
  public.ingest_finish_indexing(
    (select id from ids where name = 'reindex_job'), (select id from ids where name = 'lease'),
    (select id from ids where name = 'run')
  ),
  'ready',
  'the re-index finishes'
);

select tests.authenticate_as(tests.id('ava'));
select is(
  (select array_agg(s.content) from public.search_chunks(tests.id('workspace_a'), tests.embedding(0), 'express') as s),
  array['Express shipping arrives tomorrow.'],
  'then search switches to the new sections in one step'
);
select tests.clear_authentication();

-- ---------------------------------------------------------------------------
-- A small workspace next to a big one
-- ---------------------------------------------------------------------------

-- Workspace B gets 300 sections that are all closer to the question than any
-- of workspace A's. The HNSW index filters by workspace after it scans, so
-- without an iterative scan workspace A could get nothing back.
select tests.ready_document(
  tests.id('ben'), tests.id('workspace_b'),
  (select jsonb_agg(jsonb_build_object(
     'content', 'Bayside note number ' || i || '.', 'axis', 6, 'toward', 7, 'turn', i * 0.001
   )) from generate_series(1, 300) as i)
);
select ok(
  (select p.proconfig @> array['hnsw.ef_search=100', 'hnsw.iterative_scan=strict_order']
   from pg_proc as p
   where p.oid = 'private.search_chunks_core(uuid, extensions.halfvec, text, integer, text, text, double precision, integer, integer)'::regprocedure),
  'the meaning search scans HNSW iteratively, in exact distance order'
);

set local enable_seqscan = off;
select tests.authenticate_as(tests.id('ava'));
select is(
  pg_temp.headings(tests.embedding(6), null, 5),
  array['Shipping'],
  'a small workspace still gets its sections when a big one''s are all closer'
);
select tests.clear_authentication();
reset enable_seqscan;

select * from finish();
rollback;
