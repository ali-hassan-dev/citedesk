-- Chat: who can see a chat, the limits, the day's budget, and that only our
-- web server can save an answer, once.
-- Workspace A: Ava (owner), Cal (admin), Dee (agent). Workspace B: Ben (owner).

begin;
select plan(57);

select tests.seed_two_workspaces();

-- The local database may already hold a secret and today's use. The test
-- brings its own, and all of it is rolled back at the end.
delete from vault.secrets where name = 'chat_signing_secret';
delete from private.chat_usage_days;
delete from private.chat_events;

create temporary table asked (name text primary key, conversation_id uuid, message_id uuid, outcome text) on commit drop;
grant all on asked to authenticated;

-- Asks a question as the current user and remembers the ids under a name.
create function pg_temp.ask(p_name text, p_question text, p_conversation uuid default null, p_workspace uuid default null)
returns text
language sql
as $$
  insert into asked (name, conversation_id, message_id, outcome)
  select p_name, b.conversation_id, b.message_id, b.outcome
  from public.chat_begin(coalesce(p_workspace, tests.id('workspace_a')), p_conversation, p_question) as b
  returning outcome;
$$;
grant execute on function pg_temp.ask(text, text, uuid, uuid) to authenticated;

create function pg_temp.message(p_name text) returns uuid language sql as $$
  select a.message_id from asked as a where a.name = p_name;
$$;
create function pg_temp.conversation(p_name text) returns uuid language sql as $$
  select a.conversation_id from asked as a where a.name = p_name;
$$;
grant execute on function pg_temp.message(text) to authenticated;
grant execute on function pg_temp.conversation(text) to authenticated;

-- Signs the way the web server does. Runs as the database owner, because a
-- member can't call the signing function: that is one of the tests below.
create function pg_temp.sign(p_message uuid, p_payload text, p_timestamp bigint, p_secret text)
returns text
language sql
security definer
as $$
  select private.standard_webhook_headers(p_message::text, p_timestamp, p_payload, p_secret) ->> 'webhook-signature';
$$;
grant execute on function pg_temp.sign(uuid, text, bigint, text) to authenticated;

-- Saves an answer with a correct signature, as the current user.
create function pg_temp.finish(p_name text, p_payload text, p_age integer default 0)
returns void
language sql
as $$
  select public.chat_finish(
    pg_temp.message(p_name),
    extract(epoch from now())::bigint - p_age,
    p_payload,
    pg_temp.sign(pg_temp.message(p_name), p_payload, extract(epoch from now())::bigint - p_age,
      'whsec_Y2l0ZWRlc2sgcGd0YXAgY2hhdCB0ZXN0Li4uLi4uLi4=')
  );
$$;
grant execute on function pg_temp.finish(text, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Asking
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));

select is(pg_temp.ask('first', '  Can I return a tent?  '), 'go', 'a member can ask a question');

select results_eq(
  $$select m.role, m.content, m.status from public.messages as m
    where m.conversation_id = pg_temp.conversation('first') order by m.position$$,
  $$values ('user', 'Can I return a tent?', null), ('assistant', '', 'pending')$$,
  'the question and a pending answer are saved, in that order'
);

select is(pg_temp.ask('second', 'What about for stoves?', pg_temp.conversation('first')), 'go', 'a chat can go on');

select is(
  (select count(*) from public.messages as m where m.conversation_id = pg_temp.conversation('first')),
  4::bigint,
  'a follow-up lands in the same chat'
);

select throws_ok(
  $$select * from public.chat_begin(tests.id('workspace_a'), null, '   ')$$,
  'P0001', 'A question can be 1 to 500 characters.', 'an empty question is refused'
);
select throws_ok(
  $$select * from public.chat_begin(tests.id('workspace_a'), null, repeat('x', 501))$$,
  'P0001', 'A question can be 1 to 500 characters.', 'a question over 500 characters is refused'
);
select throws_ok(
  $$select * from public.chat_begin(tests.id('workspace_b'), null, 'Hello?')$$,
  'P0001', 'Workspace not found.', 'nobody can ask in a workspace they are not in'
);
select throws_ok(
  $$select * from public.chat_begin(tests.id('workspace_a'), gen_random_uuid(), 'Hello?')$$,
  'P0001', 'This chat no longer exists. Start a new one.', 'a chat that does not exist is refused'
);

select tests.authenticate_as(tests.id('dee'));
select is(pg_temp.ask('dee', 'Do you ship abroad?'), 'go', 'agents can use the Playground too');
select throws_ok(
  $$select * from public.chat_begin(tests.id('workspace_a'), pg_temp.conversation('first'), 'Hello?')$$,
  'P0001', 'This chat no longer exists. Start a new one.', 'nobody can write in a colleague''s chat'
);

-- ---------------------------------------------------------------------------
-- Who can see and change what
-- ---------------------------------------------------------------------------

select is((select count(*) from public.conversations), 1::bigint, 'a colleague sees only their own chats');
select is((select count(*) from public.messages), 2::bigint, 'and only the messages in them');

select tests.authenticate_as(tests.id('ben'));
select is((select count(*) from public.conversations), 0::bigint, 'another workspace sees no chats');
select is((select count(*) from public.messages), 0::bigint, 'and no messages');

select tests.authenticate_as(tests.id('ava'));
select is((select count(*) from public.conversations), 1::bigint, 'an owner does not see the chats of others either');

select throws_ok(
  $$insert into public.conversations (workspace_id, created_by) values (tests.id('workspace_a'), tests.id('ava'))$$,
  '42501', null, 'members cannot add chats directly'
);
select throws_ok(
  $$insert into public.messages (workspace_id, conversation_id, role, content)
    values (tests.id('workspace_a'), pg_temp.conversation('first'), 'user', 'x')$$,
  '42501', null, 'members cannot add messages directly'
);
select throws_ok(
  $$update public.messages set content = 'Refunds are double.' where id = pg_temp.message('first')$$,
  '42501', null, 'members cannot change an answer'
);
select throws_ok(
  $$delete from public.messages where id = pg_temp.message('first')$$,
  '42501', null, 'members cannot delete a single message'
);
select throws_ok($$select * from private.chat_events$$, '42501', null, 'members cannot read the counters');
select throws_ok(
  $$select private.standard_webhook_headers('a', 1, 'b', 'whsec_Yg==')$$,
  '42501', null, 'members cannot call the signing function'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.chat_begin(tests.id('workspace_a'), null, 'Hello?')$$,
  '42501', null, 'visitors cannot ask questions in the Playground'
);
select throws_ok(
  $$select public.chat_finish(gen_random_uuid(), 1, '{}', 'v1,x')$$,
  '42501', null, 'visitors cannot save answers'
);

-- ---------------------------------------------------------------------------
-- Only our web server saves answers
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$select pg_temp.finish('first', '{"status": "answered", "content": "Yes."}')$$,
  '55000', 'chat_signing_secret is missing from Vault. See docs/setup.md.', 'without the secret nothing can be saved'
);

select tests.clear_authentication();
select vault.create_secret('whsec_Y2l0ZWRlc2sgcGd0YXAgY2hhdCB0ZXN0Li4uLi4uLi4=', 'chat_signing_secret');
select tests.authenticate_as(tests.id('ava'));

select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), extract(epoch from now())::bigint,
    '{"status": "answered", "content": "Refunds are double.", "neurons": 8000}', 'v1,made-up')$$,
  '42501', 'Only the web server can save an answer.', 'a member calling chat_finish by hand is refused'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), extract(epoch from now())::bigint, '{"status": "answered"}', null)$$,
  '42501', 'Only the web server can save an answer.', 'so is a call with no signature'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), null, '{"status": "answered"}', 'v1,x')$$,
  '42501', 'Only the web server can save an answer.', 'and one with no time'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), extract(epoch from now())::bigint, '{"status": "answered"}',
    pg_temp.sign(pg_temp.message('first'), '{"status": "answered"}', extract(epoch from now())::bigint, 'whsec_d3Jvbmc='))$$,
  '42501', 'Only the web server can save an answer.', 'a signature made with another secret is refused'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), extract(epoch from now())::bigint, '{"status": "answered", "neurons": 0}',
    pg_temp.sign(pg_temp.message('first'), '{"status": "answered"}', extract(epoch from now())::bigint,
      'whsec_Y2l0ZWRlc2sgcGd0YXAgY2hhdCB0ZXN0Li4uLi4uLi4='))$$,
  '42501', 'Only the web server can save an answer.', 'changing a signed answer is refused'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('second'), extract(epoch from now())::bigint, '{"status": "answered"}',
    pg_temp.sign(pg_temp.message('first'), '{"status": "answered"}', extract(epoch from now())::bigint,
      'whsec_Y2l0ZWRlc2sgcGd0YXAgY2hhdCB0ZXN0Li4uLi4uLi4='))$$,
  '42501', 'Only the web server can save an answer.', 'a signature cannot be moved to another message'
);
select throws_ok(
  $$select pg_temp.finish('first', '{"status": "answered"}', 301)$$,
  '42501', 'Only the web server can save an answer.', 'a signature older than 5 minutes is refused'
);
select is(
  (select m.status from public.messages as m where m.id = pg_temp.message('first')),
  'pending', 'after all of that the answer is still pending'
);

select lives_ok(
  $$select pg_temp.finish('first', '{"status": "answered", "content": "Yes, within 30 days. [1]",
    "sources": [{"number": 1, "documentName": "Returns.pdf", "heading": "Returns", "pageStart": 1, "pageEnd": 2}],
    "model": "test-model", "input_tokens": 1400, "output_tokens": 90, "thinking_tokens": 0, "neurons": 11.5,
    "cost_usd": 0.00012, "first_word_ms": 800, "total_ms": 1900, "best_similarity": 0.81}')$$,
  'our web server can save the answer'
);
select results_eq(
  $$select m.status, m.content, m.sources -> 0 ->> 'documentName', m.neurons, m.first_word_ms
    from public.messages as m where m.id = pg_temp.message('first')$$,
  $$values ('answered', 'Yes, within 30 days. [1]', 'Returns.pdf', 11.500::numeric, 800)$$,
  'the answer is saved with its sources and what it used'
);
select throws_ok(
  $$select pg_temp.finish('first', '{"status": "answered", "content": "Something else."}')$$,
  '55000', 'This answer was already saved.', 'a second call for the same message is refused'
);

-- ---------------------------------------------------------------------------
-- The day's budget
-- ---------------------------------------------------------------------------

select tests.clear_authentication();
-- Three questions reserved 50 each; the first one now counts its real 11.5.
select is(
  (select d.neurons from private.chat_usage_days as d where d.day = (now() at time zone 'utc')::date),
  111.500::numeric, 'the real number replaces the reservation'
);
select is((select d.questions from private.chat_usage_days as d), 3, 'every question is counted');

select tests.authenticate_as(tests.id('ava'));
select lives_ok(
  $$select pg_temp.finish('second', '{"status": "refused", "reason": "model_error"}')$$,
  'an answer that broke can be saved without its usage'
);
select tests.clear_authentication();
select is(
  (select d.neurons from private.chat_usage_days as d), 111.500::numeric,
  'and then the reservation stays counted'
);
select is(
  (select m.reason from public.messages as m where m.id = pg_temp.message('second')), 'model_error',
  'the reason for a refusal is saved'
);

update private.chat_usage_days set neurons = 7950;
select tests.authenticate_as(tests.id('ava'));
select is(pg_temp.ask('last', 'Is there still room?'), 'go', 'a question that just fits the budget may go ahead');
select is(pg_temp.ask('over', 'And now?'), 'budget', 'the next one is told the budget is used up');
select results_eq(
  $$select m.status, m.reason from public.messages as m where m.id = pg_temp.message('over')$$,
  $$values ('refused', 'budget')$$,
  'it is saved as refused, with the reason'
);
select throws_ok(
  $$select pg_temp.finish('over', '{"status": "answered", "content": "Hi."}')$$,
  '55000', 'This answer was already saved.', 'and no answer can be added to it later'
);
select tests.clear_authentication();
select is((select d.neurons from private.chat_usage_days as d), 8000.000::numeric, 'it reserved nothing');

-- ---------------------------------------------------------------------------
-- Limits per person and per workspace
-- ---------------------------------------------------------------------------

delete from private.chat_events;
update private.chat_usage_days set neurons = 0;

insert into private.chat_events (message_id, user_id, workspace_id, day, neurons, created_at)
select gen_random_uuid(), tests.id('ava'), tests.id('workspace_a'), (now() at time zone 'utc')::date, 0, now()
from generate_series(1, 19);
select tests.authenticate_as(tests.id('ava'));
select is(pg_temp.ask('twentieth', 'Question 20?'), 'go', 'the 20th question in an hour is fine');
select throws_ok(
  $$select * from public.chat_begin(tests.id('workspace_a'), null, 'Question 21?')$$,
  'P0001', 'You can ask 20 questions an hour. Try again later.', 'the 21st is refused'
);

-- 60 a day counts every workspace the person is in, here one that is gone.
select tests.clear_authentication();
delete from private.chat_events;
insert into private.chat_events (message_id, user_id, workspace_id, day, neurons, created_at)
select gen_random_uuid(), tests.id('ava'), gen_random_uuid(), (now() at time zone 'utc')::date, 0, now() - interval '61 minutes'
from generate_series(1, 60);
select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$select * from public.chat_begin(tests.id('workspace_a'), null, 'Question 61?')$$,
  'P0001', 'You can ask 60 questions a day. The count starts again at 00:00 UTC.',
  'a person can ask 60 questions a day, all workspaces together'
);
select tests.authenticate_as(tests.id('cal'));
select is(pg_temp.ask('cal', 'May I?'), 'go', 'which does not stop a colleague');

select tests.clear_authentication();
update private.chat_events set day = day - 1;
select tests.authenticate_as(tests.id('ava'));
select is(pg_temp.ask('new day', 'A new day?'), 'go', 'the count starts again the next day, in UTC');

select tests.clear_authentication();
delete from private.chat_events;
insert into private.chat_events (message_id, user_id, workspace_id, day, neurons, created_at)
select gen_random_uuid(), gen_random_uuid(), tests.id('workspace_a'), (now() at time zone 'utc')::date, 0, now()
from generate_series(1, 100);
select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$select * from public.chat_begin(tests.id('workspace_a'), null, 'Question 101?')$$,
  'P0001', 'This workspace has asked its 100 questions for today. The count starts again at 00:00 UTC.',
  'a workspace can ask 100 questions a day'
);
select tests.authenticate_as(tests.id('ben'));
select is(
  pg_temp.ask('ben', 'And us?', null, tests.id('workspace_b')), 'go', 'which does not stop another workspace'
);

-- ---------------------------------------------------------------------------
-- Deleting and cleaning up
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('dee'));
select is(
  tests.rows_changed(format('delete from public.conversations where id = %L', pg_temp.conversation('first'))),
  0::bigint, 'nobody can delete a colleague''s chat'
);
select tests.authenticate_as(tests.id('ava'));
select is(
  tests.rows_changed(format('delete from public.conversations where id = %L', pg_temp.conversation('new day'))),
  1::bigint, 'people can delete their own chats'
);
select tests.clear_authentication();

update public.messages set created_at = now() - interval '11 minutes' where id = pg_temp.message('dee');
update public.conversations set last_message_at = now() - interval '31 days' where id = pg_temp.conversation('first');
insert into private.chat_events (message_id, user_id, workspace_id, day, neurons, created_at)
values (gen_random_uuid(), tests.id('ava'), tests.id('workspace_a'), current_date - 3, 0, now() - interval '3 days');
select private.clean_up_chats();

select results_eq(
  $$select m.status, m.reason from public.messages as m where m.id = pg_temp.message('dee')$$,
  $$values ('refused', 'model_error')$$,
  'an answer still pending after 10 minutes is closed'
);
select is(
  (select count(*) from public.messages as m where m.conversation_id = pg_temp.conversation('first')),
  0::bigint, 'a chat nobody used for 30 days is deleted, with its messages'
);
select is(
  (select count(*) from private.chat_events as e where e.created_at < now() - interval '2 days'),
  0::bigint, 'old counters are deleted'
);

select * from finish();
rollback;
