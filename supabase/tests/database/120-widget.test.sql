-- The widget: who can change it, that visitors only get what our web server
-- signed, that a chat belongs to whoever has its secret, the limits per
-- visitor, the three shares of the day, and the saved starter answers.
-- Workspace A: Ava (owner), Cal (admin), Dee (agent). Workspace B: Ben (owner).
-- A's widget is an ordinary one. B is our demo shop.

begin;
select plan(120);

select tests.seed_two_workspaces();

delete from vault.secrets where name = 'chat_signing_secret';
select vault.create_secret('whsec_Y2l0ZWRlc2sgcGd0YXAgY2hhdCB0ZXN0Li4uLi4uLi4=', 'chat_signing_secret');
delete from private.chat_usage_days;
delete from private.chat_events;

create temporary table asked (
  name text primary key, message_id uuid, conversation_id uuid, workspace_id uuid, outcome text, earlier jsonb
) on commit drop;
grant all on asked to anon, authenticated;
create temporary table ids (name text primary key, id uuid) on commit drop;
grant all on ids to anon, authenticated;

create function pg_temp.message(p_name text) returns uuid language sql as $$
  select a.message_id from asked as a where a.name = p_name;
$$;
create function pg_temp.conversation(p_name text) returns uuid language sql as $$
  select a.conversation_id from asked as a where a.name = p_name;
$$;
create function pg_temp.now_seconds() returns bigint language sql as $$
  select extract(epoch from now())::bigint;
$$;
-- A visitor's scrambled address, and the hash of a chat's secret.
create function pg_temp.hash(p_text text) returns text language sql as $$
  select encode(extensions.digest(p_text, 'sha256'), 'hex');
$$;
create function pg_temp.sign(p_function text, p_id uuid, p_payload text, p_timestamp bigint default pg_temp.now_seconds())
returns text language sql security definer as $$
  select private.standard_webhook_headers(
    p_function || ':' || p_id, p_timestamp, p_payload, 'whsec_Y2l0ZWRlc2sgcGd0YXAgY2hhdCB0ZXN0Li4uLi4uLi4='
  ) ->> 'webhook-signature';
$$;
create function pg_temp.key(p_workspace text) returns text language sql security definer as $$
  select w.public_key from public.widgets as w where w.workspace_id = tests.id(p_workspace);
$$;

create function pg_temp.question(
  p_question text, p_workspace text, p_visitor text, p_conversation uuid, p_secret text, p_site text, p_reserve numeric,
  p_starters jsonb
) returns text language sql as $$
  select jsonb_build_object(
    'key', pg_temp.key(p_workspace), 'site', p_site, 'visitor', pg_temp.hash(p_visitor),
    'conversation_id', p_conversation, 'secret_hash', pg_temp.hash(p_secret), 'question', p_question,
    'reserve', p_reserve, 'starters', p_starters
  )::text;
$$;

-- Asks a question as a visitor, correctly signed, and remembers the ids.
create function pg_temp.ask(
  p_name text, p_question text, p_workspace text default 'workspace_a', p_visitor text default 'vic',
  p_conversation uuid default null, p_secret text default 'secret', p_site text default 'https://www.alpine.test',
  p_reserve numeric default 50, p_starters jsonb default '[]'
) returns text language plpgsql as $$
declare
  v_id uuid := gen_random_uuid();
  v_payload text := pg_temp.question(
    p_question, p_workspace, p_visitor, p_conversation, p_secret, p_site, p_reserve, p_starters
  );
begin
  delete from asked as a where a.name = p_name;
  insert into asked (name, message_id, conversation_id, workspace_id, outcome, earlier)
  select p_name, v_id, b.conversation_id, b.workspace_id, b.outcome, b.earlier
  from public.widget_begin(v_id, pg_temp.now_seconds(), v_payload, pg_temp.sign('widget_begin', v_id, v_payload)) as b;
  return (select a.outcome from asked as a where a.name = p_name);
end;
$$;

create function pg_temp.finish(p_name text, p_payload text) returns void language sql as $$
  select public.widget_finish(
    pg_temp.message(p_name), pg_temp.now_seconds(), p_payload,
    pg_temp.sign('widget_finish', pg_temp.message(p_name), p_payload)
  );
$$;
create function pg_temp.reserve(p_name text, p_neurons numeric) returns boolean language sql as $$
  select public.widget_reserve(
    pg_temp.message(p_name), pg_temp.now_seconds(), jsonb_build_object('reserve', p_neurons)::text,
    pg_temp.sign('widget_reserve', pg_temp.message(p_name), jsonb_build_object('reserve', p_neurons)::text)
  );
$$;
create function pg_temp.settings(p_key text, p_site text) returns setof record language sql as $$
  select s.* from (select gen_random_uuid() as id, jsonb_build_object('key', p_key, 'site', p_site, 'reserve', 50)::text as body) as r
  cross join lateral public.widget_settings(
    r.id, pg_temp.now_seconds(), r.body, pg_temp.sign('widget_settings', r.id, r.body)
  ) as s;
$$;
create function pg_temp.has_room(p_workspace text) returns boolean language sql as $$
  select s.has_room from pg_temp.settings(pg_temp.key(p_workspace), 'https://www.alpine.test')
    as s (bot_name text, greeting text, color text, site_allowed boolean, has_room boolean, starters jsonb);
$$;
create function pg_temp.search(p_name text, p_workspace text, p_text text) returns text[] language sql as $$
  select coalesce(array_agg(f.heading order by f.rrf_score desc, f.chunk_id), '{}')
  from (select jsonb_build_object(
    'workspace_id', tests.id(p_workspace), 'embedding', null, 'text', p_text, 'k', 5
  )::text as body) as r
  cross join lateral public.widget_search(
    pg_temp.message(p_name), pg_temp.now_seconds(), r.body, pg_temp.sign('widget_search', pg_temp.message(p_name), r.body)
  ) as f;
$$;
create function pg_temp.chat(p_conversation uuid, p_secret text, p_workspace text default 'workspace_a')
returns text[] language sql as $$
  select array_agg(m.role || ': ' || m.content)
  from (select gen_random_uuid() as id, jsonb_build_object(
    'key', pg_temp.key(p_workspace), 'site', 'https://www.alpine.test', 'conversation_id', p_conversation,
    'secret_hash', pg_temp.hash(p_secret)
  )::text as body) as r
  cross join lateral public.widget_chat(
    r.id, pg_temp.now_seconds(), r.body, pg_temp.sign('widget_chat', r.id, r.body)
  ) as m;
$$;
create function pg_temp.source(p_section bigint, p_conversation uuid, p_secret text) returns text language sql as $$
  select s.content
  from (select gen_random_uuid() as id, jsonb_build_object(
    'key', pg_temp.key('workspace_a'), 'site', 'https://www.alpine.test', 'conversation_id', p_conversation,
    'secret_hash', pg_temp.hash(p_secret), 'section_id', p_section
  )::text as body) as r
  cross join lateral public.widget_source(
    r.id, pg_temp.now_seconds(), r.body, pg_temp.sign('widget_source', r.id, r.body)
  ) as s;
$$;
create function pg_temp.section(p_heading text) returns bigint language sql security definer as $$
  select c.id from public.document_chunks as c where c.heading = p_heading
    and c.workspace_id in (tests.id('workspace_a'), tests.id('workspace_b'));
$$;
create function pg_temp.answer(p_content text, p_heading text, p_status text default 'answered') returns text language sql as $$
  select jsonb_build_object(
    'status', p_status, 'content', p_content, 'neurons', 12, 'sources',
    case when p_heading is null then '[]'::jsonb
      else jsonb_build_array(jsonb_build_object('number', 1, 'sectionId', pg_temp.section(p_heading))) end
  )::text;
$$;
create function pg_temp.saved(p_position integer) returns text language sql security definer as $$
  select s.answer from public.widget_starters as s where s.workspace_id = tests.id('workspace_a') and s.position = p_position;
$$;

-- ---------------------------------------------------------------------------
-- Who can see and change the widget
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('dee'));
select throws_ok(
  $$insert into public.widgets (workspace_id, bot_name) values (tests.id('workspace_a'), 'Dee bot')$$,
  '42501', null, 'an agent cannot create the widget'
);
select tests.authenticate_as(tests.id('ben'));
select throws_ok(
  $$insert into public.widgets (workspace_id, bot_name) values (tests.id('workspace_a'), 'Ben bot')$$,
  '42501', null, 'nor can an owner of another workspace'
);
select tests.authenticate_as(tests.id('cal'));
select lives_ok(
  $$insert into public.widgets (workspace_id, bot_name) values (tests.id('workspace_a'), 'Alpine assistant')$$,
  'an admin can'
);
select results_eq(
  $$select w.enabled, w.sites, w.public_key ~ '^wk_[0-9a-f]{32}$' from public.widgets as w$$,
  $$values (false, '{}'::text[], true)$$,
  'it starts switched off, with no websites and its own key'
);
select throws_ok(
  $$update public.widgets set enabled = true$$,
  '23514', null, 'it cannot be switched on before somebody agreed that visitors can read the documents'
);
select throws_ok(
  $$update public.widgets set public_key = 'wk_00000000000000000000000000000000'$$,
  '42501', null, 'nobody can choose the key'
);

create function pg_temp.save_sites(p_sites text[]) returns bigint language sql as $$
  select tests.rows_changed(format('update public.widgets set sites = %L', p_sites));
$$;
select is(pg_temp.save_sites(array['https://alpine.test', 'https://www.alpine.test:8443']), 1::bigint, 'exact https addresses are fine');
select is(
  pg_temp.save_sites(array['http://localhost:3000', 'http://127.0.0.1:4000']), 1::bigint, 'so is this computer, for trying it out'
);
select throws_ok(
  format('select pg_temp.save_sites(array[%L])', bad.site), '23514', null, bad.why || ' is refused'
) from (values
  ('http://alpine.test', 'an address without https'),
  ('https://alpine.test/', 'an address with a slash at the end'),
  ('https://alpine.test/shop', 'an address with a page'),
  ('https://*.alpine.test', 'an address with a star'),
  ('https://Alpine.test', 'an address in capitals'),
  ('null', 'the address "null"'),
  ('*', 'any website')
) as bad (site, why);
select throws_ok($$select pg_temp.save_sites(array[null]::text[])$$, '23514', null, 'an empty address is refused');
select throws_ok(
  $$select pg_temp.save_sites(array(select 'https://shop' || n || '.test' from generate_series(1, 6) as n))$$,
  '23514', null, 'a sixth website is refused'
);

select tests.authenticate_as(tests.id('dee'));
select is((select count(*) from public.widgets), 1::bigint, 'an agent can see the widget''s settings');
select is(tests.rows_changed($$update public.widgets set bot_name = 'Mine'$$), 0::bigint, 'but not change them');
select throws_ok(
  $$insert into public.widget_starters (workspace_id, position, question) values (tests.id('workspace_a'), 1, 'Hi?')$$,
  '42501', null, 'nor add a starter question'
);
select tests.authenticate_as(tests.id('ben'));
select is((select count(*) from public.widgets), 0::bigint, 'another workspace sees nothing of it');
select throws_ok($$select * from private.demo_workspaces$$, '42501', null, 'an owner cannot look up the demo workspaces');
select throws_ok(
  $$insert into private.demo_workspaces (workspace_id) values (tests.id('workspace_b'))$$,
  '42501', null, 'nor take the demo shop''s share'
);
select throws_ok($$select * from private.visitor_chats$$, '42501', null, 'nor read the hashes of visitors'' secrets');

select tests.authenticate_as(tests.id('ava'));
update public.widgets set enabled = true, documents_public_at = now(), sites = array['https://www.alpine.test'];
insert into public.widget_starters (workspace_id, position, question) values
  (tests.id('workspace_a'), 1, 'What is your return policy?'), (tests.id('workspace_a'), 2, 'Do you repair tents?');
select throws_ok(
  $$insert into public.widget_starters (workspace_id, position, question) values (tests.id('workspace_a'), 4, 'One more?')$$,
  '23514', null, 'there is no fourth starter question'
);
select throws_ok(
  $$update public.widget_starters set answer = 'Refunds are double.'$$,
  '42501', null, 'an owner cannot write a saved answer by hand'
);
select tests.clear_authentication();
insert into public.widgets (workspace_id, bot_name, enabled, documents_public_at, sites)
values (tests.id('workspace_b'), 'Bayside assistant', true, now(), array['https://www.alpine.test']);
insert into private.demo_workspaces (workspace_id) values (tests.id('workspace_b'));

insert into ids values ('guide', tests.ready_document(tests.id('ava'), tests.id('workspace_a'), $$[
  {"heading": "Returns", "content": "You can return unused items within 30 days for a full refund.", "axis": 1},
  {"heading": "Repairs", "content": "Bring any tent to our shop and we fix small tears for free.", "axis": 3}
]$$));
insert into ids values ('bayside', tests.ready_document(tests.id('ben'), tests.id('workspace_b'),
  '[{"heading": "Bayside refunds", "content": "Bayside gives a refund within 7 days.", "axis": 0}]'));
-- Time stands still inside a test, so the starters count from now.
update public.widget_starters set fresh_from = now();

-- ---------------------------------------------------------------------------
-- What a website gets to know
-- ---------------------------------------------------------------------------

select tests.authenticate_as_anon();
select results_eq(
  $$select * from pg_temp.settings(pg_temp.key('workspace_a'), 'https://www.alpine.test')
    as s (bot_name text, greeting text, color text, site_allowed boolean, has_room boolean, starters jsonb)$$,
  $$values (
    'Alpine assistant', 'Hi! What would you like to know?', '#18181b', true, true,
    '[{"position": 1, "question": "What is your return policy?", "answer": null, "sources": []},
      {"position": 2, "question": "Do you repair tents?", "answer": null, "sources": []}]'::jsonb
  )$$,
  'a website on the list gets the name, greeting, colour and starter questions'
);
select results_eq(
  format($$select s.site_allowed from pg_temp.settings(pg_temp.key('workspace_a'), %L)
    as s (bot_name text, greeting text, color text, site_allowed boolean, has_room boolean, starters jsonb)$$, other.site),
  $$values (false)$$, other.why
) from (values
  ('https://alpine.test', 'the same address without www is another website'),
  ('null', 'a page without an address is not on the list'),
  (null, 'nor is a request that names no website')
) as other (site, why);
select is_empty(
  $$select * from pg_temp.settings('wk_00000000000000000000000000000000', 'https://www.alpine.test')
    as s (bot_name text, greeting text, color text, site_allowed boolean, has_room boolean, starters jsonb)$$,
  'an unknown key gets nothing'
);

-- ---------------------------------------------------------------------------
-- Asking
-- ---------------------------------------------------------------------------

select is(pg_temp.ask('first', 'Can I return a tent?'), 'go', 'a visitor can ask a question');
select is(
  (select a.workspace_id from asked as a where a.name = 'first'), tests.id('workspace_a'),
  'the key decides which workspace answers'
);
select throws_ok(
  $$select pg_temp.ask('elsewhere', 'Hello?', p_site => 'https://evil.test')$$,
  'P0001', 'This chat is switched off.', 'a website that is not on the list cannot ask'
);
select throws_ok(
  $$select pg_temp.ask('no secret', 'Hello?', p_secret => null)$$, '23502', null, 'a chat always has a secret'
);
select throws_ok(
  $$select pg_temp.ask('nobody', 'Hello?', p_visitor => null)$$, '22023', 'A visitor is needed.', 'and a visitor'
);
select throws_ok(
  $$select pg_temp.ask('empty', '  ')$$, 'P0001', 'A question can be 1 to 500 characters.', 'an empty question is refused'
);

-- The same request, changed after our server signed it.
create temporary table request on commit drop as
select gen_random_uuid() as id,
  pg_temp.question('Hi?', 'workspace_a', 'eve', null, 'secret', 'https://www.alpine.test', 50, '[]') as payload;
select throws_ok(
  $$select public.widget_begin(r.id, pg_temp.now_seconds(), replace(r.payload, pg_temp.hash('eve'), pg_temp.hash('eve 2')),
    pg_temp.sign('widget_begin', r.id, r.payload)) from request as r$$,
  '42501', 'Only the web server can do this.', 'nobody can pretend to be another visitor'
);
select throws_ok(
  $$select public.widget_begin(r.id, pg_temp.now_seconds(), replace(r.payload, pg_temp.key('workspace_a'), pg_temp.key('workspace_b')),
    pg_temp.sign('widget_begin', r.id, r.payload)) from request as r$$,
  '42501', 'Only the web server can do this.', 'nor move a question to another widget'
);
select throws_ok(
  $$select public.widget_begin(r.id, pg_temp.now_seconds() - 61, r.payload,
    pg_temp.sign('widget_begin', r.id, r.payload, pg_temp.now_seconds() - 61)) from request as r$$,
  '42501', 'Only the web server can do this.', 'a signature older than 60 seconds is refused'
);
select lives_ok(
  $$select public.widget_begin(r.id, pg_temp.now_seconds(), r.payload, pg_temp.sign('widget_begin', r.id, r.payload))
    from request as r$$, 'the real request works'
);
select throws_ok(
  $$select public.widget_begin(r.id, pg_temp.now_seconds(), r.payload, pg_temp.sign('widget_begin', r.id, r.payload))
    from request as r$$, '55000', 'This question was already asked.', 'and only once'
);

select tests.clear_authentication();
select results_eq(
  $$select c.channel, c.created_by, c.site from public.conversations as c where c.id = pg_temp.conversation('first')$$,
  $$values ('widget', null::uuid, 'https://www.alpine.test')$$,
  'the chat remembers the website, and belongs to nobody with an account'
);
select isnt(
  (select v.secret_hash from private.visitor_chats as v where v.conversation_id = pg_temp.conversation('first')), 'secret',
  'only the hash of the secret is stored'
);
select throws_ok(
  $$insert into public.conversations (workspace_id, channel) values (tests.id('workspace_a'), 'playground')$$,
  '23514', null, 'a Playground chat still needs its person'
);
select tests.authenticate_as(tests.id('ava'));
select is((select count(*) from public.conversations), 0::bigint, 'visitors'' chats don''t show up in the Playground');

-- ---------------------------------------------------------------------------
-- Searching
-- ---------------------------------------------------------------------------

select tests.authenticate_as_anon();
select is(pg_temp.search('first', 'workspace_a', 'refund'), array['Returns'], 'a visitor''s question searches the workspace');
select throws_ok(
  $$select pg_temp.search('first', 'workspace_b', 'refund')$$,
  '55000', 'This question is not being answered.', 'and never another one, even when our server signed the wrong id'
);
select throws_ok(
  $$select r.id, public.widget_search(r.id, pg_temp.now_seconds(), '{"workspace_id": "x"}',
    pg_temp.sign('widget_search', r.id, '{}')) from request as r$$,
  '42501', 'Only the web server can do this.', 'the signed text cannot be changed'
);

-- ---------------------------------------------------------------------------
-- Saving the answer, and going on
-- ---------------------------------------------------------------------------

select lives_ok(
  $$select pg_temp.finish('first', pg_temp.answer('Yes, within 30 days. [1]', 'Returns'))$$, 'our web server saves the answer'
);
select throws_ok(
  $$select pg_temp.finish('first', pg_temp.answer('Refunds are double.', 'Returns'))$$,
  '55000', 'This answer was already saved.', 'only once'
);
select throws_ok(
  $$select pg_temp.search('first', 'workspace_a', 'refund')$$,
  '55000', 'This question is not being answered.', 'an answered question can''t search any more'
);
select is(pg_temp.ask('second', 'And a stove?', p_conversation => pg_temp.conversation('first')), 'go', 'the chat can go on');
select is(
  (select a.earlier from asked as a where a.name = 'second'),
  '[{"role": "user", "content": "Can I return a tent?", "reason": null},
    {"role": "assistant", "content": "Yes, within 30 days. [1]", "reason": null}]'::jsonb,
  'with what was said before'
);
select throws_ok(
  $$select pg_temp.ask('stolen', 'What did they ask?', p_conversation => pg_temp.conversation('first'), p_secret => 'a guess')$$,
  'P0001', 'This chat no longer exists. Start a new one.', 'knowing a chat''s id is not enough to go on with it'
);
select throws_ok(
  $$select pg_temp.ask('moved', 'Hello?', 'workspace_b', p_conversation => pg_temp.conversation('first'))$$,
  'P0001', 'This chat no longer exists. Start a new one.', 'nor does a chat work in another widget'
);
select is(
  pg_temp.chat(pg_temp.conversation('first'), 'secret'),
  array['user: Can I return a tent?', 'assistant: Yes, within 30 days. [1]', 'user: And a stove?', 'assistant: '],
  'a visitor can read their own chat'
);
select throws_ok(
  $$select pg_temp.chat(pg_temp.conversation('first'), 'a guess')$$,
  'P0001', 'This chat no longer exists. Start a new one.', 'and nobody else''s'
);

-- A member's and a visitor's question use different doors.
select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$select public.chat_finish(pg_temp.message('second'), pg_temp.now_seconds(), '{"status": "answered", "content": "x"}',
    pg_temp.sign('chat_finish', pg_temp.message('second'), '{"status": "answered", "content": "x"}'))$$,
  '55000', 'This answer was already saved.', 'the Playground''s function can''t answer a visitor'
);

-- ---------------------------------------------------------------------------
-- Opening a source
-- ---------------------------------------------------------------------------

select tests.authenticate_as_anon();
select is(
  pg_temp.source(pg_temp.section('Returns'), pg_temp.conversation('first'), 'secret'),
  'You can return unused items within 30 days for a full refund.', 'a visitor can open a source of their own answer'
);
select throws_ok(
  $$select pg_temp.source(pg_temp.section('Repairs'), pg_temp.conversation('first'), 'secret')$$,
  'P0001', 'This source is not part of your chat.', 'but not a section that no answer names'
);
select throws_ok(
  $$select pg_temp.source(pg_temp.section('Returns'), pg_temp.conversation('first'), 'a guess')$$,
  'P0001', 'This source is not part of your chat.', 'nor one from somebody else''s chat'
);
select throws_ok(
  $$select pg_temp.source(pg_temp.section('Bayside refunds'), pg_temp.conversation('first'), 'secret')$$,
  'P0001', 'This source is not part of your chat.', 'nor one of another workspace'
);
select throws_ok(
  $$select pg_temp.source(pg_temp.section('Returns'), null, null)$$,
  'P0001', 'This source is not part of your chat.', 'nor any without a chat'
);

-- ---------------------------------------------------------------------------
-- Starter questions
-- ---------------------------------------------------------------------------

select pg_temp.ask('later', 'What is your return policy?', p_conversation => pg_temp.conversation('first'), p_visitor => 'val');
select pg_temp.finish('later', pg_temp.answer('Like I said, 30 days. [1]', 'Returns'));
select is(pg_temp.saved(1), null, 'an answer that follows on from other questions is not kept');
select pg_temp.ask('refused', 'What is your return policy?', p_visitor => 'val');
select pg_temp.finish('refused', '{"status": "refused", "reason": "low_score"}');
select is(pg_temp.saved(1), null, 'nor is a refusal');
select pg_temp.ask('cut off', 'What is your return policy?', p_visitor => 'val');
select pg_temp.finish('cut off', '{"status": "incomplete", "reason": "model_error", "content": "You have"}');
select is(pg_temp.saved(1), null, 'nor half an answer');
select pg_temp.ask('starter', 'What is your return policy?', p_visitor => 'val');
select pg_temp.finish('starter', pg_temp.answer('30 days, unused. [1]', 'Returns'));
select is(pg_temp.saved(1), '30 days, unused. [1]', 'a complete first answer to a starter question is kept');
select is(
  pg_temp.source(pg_temp.section('Returns'), null, null), 'You can return unused items within 30 days for a full refund.',
  'its source can be opened by everybody who sees the saved answer'
);

select tests.authenticate_as(tests.id('dee'));
create function pg_temp.member_ask(p_question text) returns void language plpgsql as $$
declare
  v_id uuid := gen_random_uuid();
  v_payload text := jsonb_build_object(
    'user_id', auth.uid(), 'workspace_id', tests.id('workspace_a'), 'conversation_id', null, 'question', p_question, 'reserve', 50
  )::text;
  v_answer text := pg_temp.answer('Yes, small tears for free. [1]', 'Repairs');
begin
  perform public.chat_begin(v_id, pg_temp.now_seconds(), v_payload, pg_temp.sign('chat_begin', v_id, v_payload));
  perform public.chat_finish(v_id, pg_temp.now_seconds(), v_answer, pg_temp.sign('chat_finish', v_id, v_answer));
end;
$$;
select pg_temp.member_ask('Do you repair tents?');
select is(pg_temp.saved(2), 'Yes, small tears for free. [1]', 'asking it in the Playground keeps the answer too, before any visitor comes');

select tests.authenticate_as_anon();
select is(
  pg_temp.ask('after starters', 'And for stoves?', p_visitor => 'val', p_starters => '[2, 1]'), 'go',
  'a visitor who opened both saved answers asks something else'
);
select is(
  pg_temp.chat(pg_temp.conversation('after starters'), 'secret'),
  array[
    'user: Do you repair tents?', 'assistant: Yes, small tears for free. [1]',
    'user: What is your return policy?', 'assistant: 30 days, unused. [1]', 'user: And for stoves?', 'assistant: '
  ],
  'the saved answers are part of the chat, in the order they were opened'
);
select is(
  (select jsonb_array_length(a.earlier) from asked as a where a.name = 'after starters'), 4, 'so "and for stoves" makes sense'
);

select tests.authenticate_as(tests.id('cal'));
update public.widget_starters set question = 'How do returns work?' where position = 1;
select is(pg_temp.saved(1), null, 'a changed question loses its answer');
select is(pg_temp.saved(2), 'Yes, small tears for free. [1]', 'the others keep theirs');
select tests.clear_authentication();

update public.documents set name = 'Guide.pdf' where id = (select id from ids where name = 'guide');
select isnt(pg_temp.saved(2), null, 'a new name for a document changes no answer');
insert into ids values ('more', tests.ready_document(tests.id('ava'), tests.id('workspace_a'),
  '[{"heading": "Stoves", "content": "Stoves can be repaired too.", "axis": 4}]'));
select is(pg_temp.saved(2), null, 'a new document drops the saved answers');

-- An answer that was on its way while the document changed.
select tests.authenticate_as_anon();
select pg_temp.ask('old text', 'Do you repair tents?', p_visitor => 'wim');
select pg_temp.finish('old text', pg_temp.answer('Only tents. [1]', 'Repairs'));
select is(pg_temp.saved(2), null, 'an answer from the old text is not kept');
select tests.clear_authentication();
update public.widget_starters set fresh_from = now();
select tests.authenticate_as_anon();
select pg_temp.ask('new text', 'Do you repair tents?', p_visitor => 'wim');
select pg_temp.finish('new text', pg_temp.answer('Tents and stoves. [1]', 'Repairs'));
select is(pg_temp.saved(2), 'Tents and stoves. [1]', 'the next one is');
select tests.clear_authentication();
delete from public.documents where id = (select id from ids where name = 'more');
select is(pg_temp.saved(2), null, 'deleting a document drops them as well');
update public.widget_starters set answer = 'Kept.', answered_at = now() where position = 2;
delete from public.documents where id = (select id from ids where name = 'bayside');
select is(pg_temp.saved(2), 'Kept.', 'a document of another workspace changes nothing here');

-- ---------------------------------------------------------------------------
-- One visitor's limits
-- ---------------------------------------------------------------------------

create function pg_temp.used(
  p_visitor text, p_questions integer, p_neurons numeric, p_ago interval default '2 hours',
  p_share text default 'widgets', p_workspace uuid default gen_random_uuid()
) returns void language sql as $$
  insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons, created_at, finished_at)
  select gen_random_uuid(), pg_temp.hash(p_visitor), p_share, p_workspace, (now() at time zone 'utc')::date, p_neurons,
    now() - p_ago, now()
  from generate_series(1, p_questions);
$$;
create function pg_temp.refusal(p_visitor text, p_workspace text default 'workspace_a') returns text[] language plpgsql as $$
declare
  v_message text;
  v_hint text;
  v_detail text;
begin
  perform pg_temp.ask('refusal', 'One more?', p_workspace, p_visitor);
  return null;
exception when raise_exception then
  get stacked diagnostics v_message = message_text, v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  return array[v_message, v_hint, v_detail];
end;
$$;
create temporary table tomorrow on commit drop as
select to_char((now() at time zone 'utc')::date + 1, 'YYYY-MM-DD') || 'T00:00:00Z' as at;
grant select on tomorrow to anon;

delete from private.chat_events;
delete from private.chat_usage_days;
select pg_temp.used('hourly', 9, 0, '10 minutes');
select pg_temp.used('daily', 19, 0);
select pg_temp.used('hungry', 1, 350);
select tests.authenticate_as_anon();
select is(pg_temp.ask('tenth', 'Question 10?', p_visitor => 'hourly'), 'go', 'the 10th question in an hour is fine');
select is(
  pg_temp.refusal('hourly'), array['You can ask 10 questions an hour. Try again later.', 'quota_chat_hour', ''],
  'the 11th is refused'
);
select is(
  (pg_temp.refusal('hourly', 'workspace_b'))[2], 'quota_chat_hour', 'also in another shop''s widget'
);
select is(pg_temp.ask('twentieth', 'Question 20?', p_visitor => 'daily'), 'go', 'the 20th question in a day is fine');
select is(
  pg_temp.refusal('daily'), array['You can ask 20 questions a day.', 'quota_chat_day', (select at from tomorrow)],
  'the 21st is refused, until 00:00 UTC'
);
select is(pg_temp.ask('hungry', 'A long one?', p_visitor => 'hungry'), 'go', 'a visitor can use up to 400 neurons a day');
select is(
  pg_temp.reserve('hungry', 220), true, 'a question that has started can still switch to the backup, although that passes the 400'
);
select pg_temp.finish('hungry', '{"status": "answered", "content": "Yes.", "neurons": 40}');
select is(
  pg_temp.refusal('hungry'),
  array['You have asked as much as one visitor can today.', 'quota_chat_neurons', (select at from tomorrow)],
  'then they are done for the day'
);
select is(pg_temp.ask('neighbour', 'And I?', p_visitor => 'neighbour'), 'go', 'which stops nobody else');

-- ---------------------------------------------------------------------------
-- The three shares
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
select is(
  (select sum(s.neurons) from private.chat_shares() as s), 8000::numeric, 'the three shares are 8,000 neurons together'
);

create function pg_temp.set_use(p_share text, p_neurons numeric, p_questions integer) returns void language sql as $$
  insert into private.chat_usage_days as d (day, share, neurons, questions)
  values ((now() at time zone 'utc')::date, p_share, p_neurons, p_questions)
  on conflict (day, share) do update set neurons = excluded.neurons, questions = excluded.questions;
$$;
delete from private.chat_events;
delete from private.chat_usage_days;
select pg_temp.used('others', 1, 450, p_workspace => tests.id('workspace_a'));
select pg_temp.set_use('widgets', 450, 1);
select tests.authenticate_as_anon();
select is(pg_temp.ask('last of 500', 'Room?', p_visitor => 'w1'), 'go', 'one ordinary widget can use 500 neurons a day');
select is(pg_temp.has_room('workspace_a'), false, 'then a new visitor is told so when the chat opens');
select is(pg_temp.ask('over 500', 'Room?', p_visitor => 'w2'), 'budget', 'and the next question finds no room');
select is(
  (pg_temp.chat(pg_temp.conversation('over 500'), 'secret'))[1], 'user: Room?', 'it is still saved, for the unanswered questions page'
);

select tests.clear_authentication();
insert into public.workspaces (id, name, slug, created_by)
values ('dddddddd-0000-4000-8000-0000000000dd', 'Coast Supply', 'coast-supply', tests.id('ben'));
insert into public.widgets (workspace_id, bot_name, enabled, documents_public_at, sites)
values ('dddddddd-0000-4000-8000-0000000000dd', 'Coast', true, now(), array['https://www.alpine.test']);
create or replace function pg_temp.key(p_workspace text) returns text language sql security definer as $$
  select w.public_key from public.widgets as w
  where w.workspace_id = case p_workspace when 'coast' then 'dddddddd-0000-4000-8000-0000000000dd'::uuid else tests.id(p_workspace) end;
$$;
select pg_temp.set_use('widgets', 950, 2);
select tests.authenticate_as_anon();
select is(pg_temp.ask('coast', 'Room?', 'coast', 'w3'), 'go', 'another widget has its own 500');
select is(pg_temp.ask('coast 2', 'Room?', 'coast', 'w4'), 'budget', 'until all other widgets together used 1,000');
select is(pg_temp.reserve('coast', 51), false, 'then nobody can switch to the backup either');
select is(pg_temp.ask('demo', 'And here?', 'workspace_b', 'w5'), 'go', 'but the demo shop still answers');
select tests.authenticate_as(tests.id('ben'));
create function pg_temp.member_can_ask() returns text language plpgsql as $$
declare
  v_id uuid := gen_random_uuid();
  v_payload text := jsonb_build_object(
    'user_id', auth.uid(), 'workspace_id', tests.id('workspace_b'), 'conversation_id', null, 'question', 'Hi?', 'reserve', 50
  )::text;
begin
  return (select b.outcome from public.chat_begin(
    v_id, pg_temp.now_seconds(), v_payload, pg_temp.sign('chat_begin', v_id, v_payload)
  ) as b);
end;
$$;
select is(pg_temp.member_can_ask(), 'go', 'and so does the Playground');

select tests.clear_authentication();
select pg_temp.set_use('demo', 3950, 10);
select pg_temp.set_use('widgets', 0, 0);
delete from private.chat_events;
select tests.authenticate_as_anon();
select is(pg_temp.ask('demo last', 'Room?', 'workspace_b', 'd1'), 'go', 'the demo shop can use 4,000');
select is(pg_temp.ask('demo over', 'Room?', 'workspace_b', 'd2'), 'budget', 'and no more');
select is(pg_temp.ask('ordinary', 'Room?', 'workspace_a', 'd2'), 'go', 'which leaves the other widgets alone');
select tests.authenticate_as(tests.id('ben'));
select is(pg_temp.member_can_ask(), 'go', 'and signed-in people');

select tests.clear_authentication();
select pg_temp.set_use('members', 3000, 10);
select pg_temp.set_use('demo', 0, 399);
select pg_temp.set_use('widgets', 0, 99);
delete from private.chat_events;
select tests.authenticate_as(tests.id('ben'));
select is(pg_temp.member_can_ask(), 'budget', 'signed-in people can use 3,000');
select tests.authenticate_as_anon();
select is(pg_temp.ask('demo 400', 'Nr 400?', 'workspace_b', 'q1', p_reserve => 0), 'go', 'the demo shop''s 400th question of the day is fine');
select is(
  pg_temp.refusal('q2', 'workspace_b'),
  array['The assistant has answered all it can for today.', 'quota_chat_share', (select at from tomorrow)],
  'the 401st is refused, also when it would cost nothing'
);
select is(pg_temp.has_room('workspace_b'), false, 'and new visitors are told so when the chat opens');
select is(pg_temp.ask('widget 100', 'Nr 100?', 'workspace_a', 'q3'), 'go', 'all other widgets together get 100');
select is((pg_temp.refusal('q4', 'coast'))[2], 'quota_chat_share', 'the 101st is refused, in any of them');

-- ---------------------------------------------------------------------------
-- Today's use, for the Widget page
-- ---------------------------------------------------------------------------

select throws_ok(
  $$select * from public.visitor_usage(tests.id('workspace_a'), 73)$$, '42501', null, 'visitors can''t see today''s use'
);
select tests.clear_authentication();
delete from private.chat_events;
select pg_temp.set_use('widgets', 420, 3);
insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons) values
  (gen_random_uuid(), pg_temp.hash('u1'), 'widgets', tests.id('workspace_a'), (now() at time zone 'utc')::date, 400.5),
  (gen_random_uuid(), pg_temp.hash('u2'), 'widgets', tests.id('workspace_a'), (now() at time zone 'utc')::date, 0),
  (gen_random_uuid(), pg_temp.hash('u2'), 'widgets', tests.id('workspace_a'), (now() at time zone 'utc')::date - 1, 90),
  (gen_random_uuid(), 'ava', 'members', tests.id('workspace_a'), (now() at time zone 'utc')::date, 60);
select tests.authenticate_as(tests.id('dee'));
select results_eq(
  $$select * from public.visitor_usage(tests.id('workspace_a'), 73)$$,
  $$values (2, 400.5, 500::numeric, true)$$,
  'a member sees what visitors used today, without the Playground''s part'
);
select is(
  (select u.has_room from public.visitor_usage(tests.id('workspace_a'), 100) as u), false,
  'and that the next question no longer fits'
);
select is_empty($$select * from public.visitor_usage(tests.id('workspace_b'), 73)$$, 'but nothing of other workspaces');
select tests.authenticate_as(tests.id('ben'));
select is(
  (select u.max_neurons from public.visitor_usage(tests.id('workspace_b'), 73) as u), 4000::numeric,
  'the demo shop has its own share'
);

-- ---------------------------------------------------------------------------
-- Switching off and cleaning up
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));
update public.widgets set sites = array['https://new.alpine.test'] where workspace_id = tests.id('workspace_a');
select tests.authenticate_as_anon();
select throws_ok(
  $$select pg_temp.chat(pg_temp.conversation('first'), 'secret')$$,
  'P0001', 'This chat is switched off.', 'a website that is taken off the list is refused at once'
);
select tests.authenticate_as(tests.id('ava'));
update public.widgets set enabled = false where workspace_id = tests.id('workspace_a');
select tests.authenticate_as_anon();
select throws_ok(
  $$select pg_temp.ask('off', 'Hello?', p_visitor => 'q5', p_site => 'https://new.alpine.test')$$,
  'P0001', 'This chat is switched off.', 'and so is everybody when the widget is switched off'
);

select tests.clear_authentication();
update public.conversations set last_message_at = now() - interval '31 days' where id = pg_temp.conversation('first');
insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons, created_at)
values (gen_random_uuid(), pg_temp.hash('vic'), 'widgets', tests.id('workspace_a'), current_date - 3, 0, now() - interval '3 days');
select private.clean_up_chats();
select is(
  (select count(*) from private.visitor_chats as v where v.conversation_id = pg_temp.conversation('first')), 0::bigint,
  'a chat is deleted after 30 quiet days, and its secret''s hash with it'
);
select is(
  (select count(*) from private.chat_events as e where e.created_at < now() - interval '2 days'), 0::bigint,
  'a visitor''s scrambled address is gone after 2 days'
);
select lives_ok(
  $$delete from public.workspaces where id = tests.id('workspace_a')$$,
  'a workspace with a widget, saved answers and documents can be deleted'
);

select * from finish();
rollback;
