-- Chat: who can see a chat, the limits, the day's budget, and that only our
-- web server can ask a question, reserve budget and save an answer.
-- Workspace A: Ava (owner), Cal (admin), Dee (agent). Workspace B: Ben (owner).

begin;
select plan(97);

select tests.seed_two_workspaces();

-- The local database may already hold a secret and today's use. The test
-- brings its own, and all of it is rolled back at the end. Everybody here is
-- signed in, so all of them use the members' share: 3,000 neurons a day.
delete from vault.secrets where name = 'chat_signing_secret';
delete from private.chat_usage_days;
delete from private.chat_events;

create temporary table asked (name text primary key, conversation_id uuid, message_id uuid, outcome text) on commit drop;
grant all on asked to authenticated;

create function pg_temp.message(p_name text) returns uuid language sql as $$
  select a.message_id from asked as a where a.name = p_name;
$$;
create function pg_temp.conversation(p_name text) returns uuid language sql as $$
  select a.conversation_id from asked as a where a.name = p_name;
$$;
create function pg_temp.seconds_ago(p_age integer) returns bigint language sql as $$
  select extract(epoch from now())::bigint - p_age;
$$;

-- Signs the way the web server does. Runs as the database owner, because a
-- member can't call the signing function: that is one of the tests below.
create function pg_temp.sign(
  p_function text, p_message uuid, p_payload text, p_timestamp bigint default pg_temp.seconds_ago(0),
  p_secret text default 'whsec_Y2l0ZWRlc2sgcGd0YXAgY2hhdCB0ZXN0Li4uLi4uLi4='
)
returns text
language sql
security definer
as $$
  select private.standard_webhook_headers(p_function || ':' || p_message, p_timestamp, p_payload, p_secret)
    ->> 'webhook-signature';
$$;

-- The text the web server signs for a question from the current user.
create function pg_temp.question(
  p_question text, p_conversation uuid default null, p_workspace uuid default null, p_reserve numeric default 50
)
returns text
language sql
as $$
  select jsonb_build_object(
    'user_id', auth.uid(), 'workspace_id', coalesce(p_workspace, tests.id('workspace_a')),
    'conversation_id', p_conversation, 'question', p_question, 'reserve', p_reserve
  )::text;
$$;

-- Asks a question with a correct signature, as the current user, and
-- remembers the ids under a name.
create function pg_temp.ask(
  p_name text, p_question text, p_conversation uuid default null, p_workspace uuid default null, p_age integer default 0
)
returns text
language plpgsql
as $$
declare
  v_id uuid := gen_random_uuid();
  v_payload text := pg_temp.question(p_question, p_conversation, p_workspace);
begin
  insert into asked (name, conversation_id, message_id, outcome)
  select p_name, b.conversation_id, v_id, b.outcome
  from public.chat_begin(
    v_id, pg_temp.seconds_ago(p_age), v_payload,
    pg_temp.sign('chat_begin', v_id, v_payload, pg_temp.seconds_ago(p_age))
  ) as b;
  return (select a.outcome from asked as a where a.name = p_name);
end;
$$;

-- Reserves more with a correct signature.
create function pg_temp.reserve(p_name text, p_neurons numeric)
returns boolean
language sql
as $$
  select public.chat_reserve(
    pg_temp.message(p_name), pg_temp.seconds_ago(0), jsonb_build_object('reserve', p_neurons)::text,
    pg_temp.sign('chat_reserve', pg_temp.message(p_name), jsonb_build_object('reserve', p_neurons)::text)
  );
$$;

-- Saves an answer with a correct signature, as the current user.
create function pg_temp.finish(p_name text, p_payload text, p_age integer default 0)
returns void
language sql
as $$
  select public.chat_finish(
    pg_temp.message(p_name), pg_temp.seconds_ago(p_age), p_payload,
    pg_temp.sign('chat_finish', pg_temp.message(p_name), p_payload, pg_temp.seconds_ago(p_age))
  );
$$;

-- ---------------------------------------------------------------------------
-- Asking
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$select pg_temp.ask('no secret', 'Hello?')$$,
  '55000', 'chat_signing_secret is missing from Vault. See docs/setup.md.', 'without the secret nobody can ask anything'
);
select tests.clear_authentication();
select vault.create_secret('whsec_Y2l0ZWRlc2sgcGd0YXAgY2hhdCB0ZXN0Li4uLi4uLi4=', 'chat_signing_secret');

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
  $$select pg_temp.ask('empty', '   ')$$,
  'P0001', 'A question can be 1 to 500 characters.', 'an empty question is refused'
);
select throws_ok(
  $$select pg_temp.ask('long', repeat('x', 501))$$,
  'P0001', 'A question can be 1 to 500 characters.', 'a question over 500 characters is refused'
);
select throws_ok(
  $$select pg_temp.ask('elsewhere', 'Hello?', null, tests.id('workspace_b'))$$,
  'P0001', 'Workspace not found.', 'nobody can ask in a workspace they are not in'
);
select throws_ok(
  $$select pg_temp.ask('no chat', 'Hello?', gen_random_uuid())$$,
  'P0001', 'This chat no longer exists. Start a new one.', 'a chat that does not exist is refused'
);

select tests.authenticate_as(tests.id('dee'));
select is(pg_temp.ask('dee', 'Do you ship abroad?'), 'go', 'agents can use the Playground too');
select throws_ok(
  $$select pg_temp.ask('not theirs', 'Hello?', pg_temp.conversation('first'))$$,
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
  $$select * from public.chat_begin(gen_random_uuid(), 1, '{}', 'v1,x')$$,
  '42501', null, 'visitors cannot ask questions in the Playground'
);
select throws_ok(
  $$select public.chat_finish(gen_random_uuid(), 1, '{}', 'v1,x')$$,
  '42501', null, 'visitors cannot save answers'
);
select throws_ok(
  $$select public.chat_reserve(gen_random_uuid(), 1, '{}', 'v1,x')$$,
  '42501', null, 'visitors cannot reserve budget'
);

-- ---------------------------------------------------------------------------
-- Only our web server starts a question
-- ---------------------------------------------------------------------------

-- What Ava could try by hand. The id and the text of one real request, kept
-- so the same signature can be used twice.
select tests.authenticate_as(tests.id('ava'));
create temporary table request on commit drop as
select gen_random_uuid() as id, pg_temp.question('Do you sell tents?') as payload;
grant all on request to authenticated;
select tests.clear_authentication();
create temporary table before on commit drop as
select d.neurons, d.questions from private.chat_usage_days as d;
select tests.authenticate_as(tests.id('ava'));

select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), r.payload, 'v1,made-up') from request as r$$,
  '42501', 'Only the web server can do this.', 'a member calling chat_begin by hand is refused'
);
select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), r.payload, null) from request as r$$,
  '42501', 'Only the web server can do this.', 'so is a question with no signature'
);
select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), r.payload,
    pg_temp.sign('chat_begin', r.id, r.payload, pg_temp.seconds_ago(0), 'whsec_d3Jvbmc=')) from request as r$$,
  '42501', 'Only the web server can do this.', 'and one signed with another secret'
);
select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), replace(r.payload, '"reserve": 50', '"reserve": 999'),
    pg_temp.sign('chat_begin', r.id, r.payload)) from request as r$$,
  '42501', 'Only the web server can do this.', 'the amount to reserve cannot be changed after signing'
);
select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0),
    replace(r.payload, tests.id('workspace_a')::text, tests.id('workspace_b')::text),
    pg_temp.sign('chat_begin', r.id, r.payload)) from request as r$$,
  '42501', 'Only the web server can do this.', 'nor the workspace'
);
select throws_ok(
  $$select public.chat_begin(gen_random_uuid(), pg_temp.seconds_ago(0), r.payload,
    pg_temp.sign('chat_begin', r.id, r.payload)) from request as r$$,
  '42501', 'Only the web server can do this.', 'nor the message id'
);
select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), r.payload,
    pg_temp.sign('chat_finish', r.id, r.payload)) from request as r$$,
  '42501', 'Only the web server can do this.', 'a signature for one function does not work for another'
);
select throws_ok(
  $$select pg_temp.ask('too old', 'Hello?', null, null, 61)$$,
  '42501', 'Only the web server can do this.', 'a signature older than 60 seconds is refused'
);
select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), replace(r.payload, '"reserve": 50', '"reserve": 1001'),
    pg_temp.sign('chat_begin', r.id, replace(r.payload, '"reserve": 50', '"reserve": 1001'))) from request as r$$,
  '22023', null, 'even our own server cannot reserve a huge part of the day at once'
);
select tests.authenticate_as(tests.id('cal'));
select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), r.payload,
    pg_temp.sign('chat_begin', r.id, r.payload)) from request as r$$,
  '42501', 'Only the web server can do this.', 'a signature made for one person does not work for a colleague'
);
select tests.clear_authentication();
select results_eq(
  $$select d.neurons, d.questions from private.chat_usage_days as d$$, $$select * from before$$,
  'after all of that nothing is reserved or counted'
);

select tests.authenticate_as(tests.id('ava'));
select lives_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), r.payload,
    pg_temp.sign('chat_begin', r.id, r.payload)) from request as r$$,
  'the real request works'
);
select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), r.payload,
    pg_temp.sign('chat_begin', r.id, r.payload)) from request as r$$,
  '55000', 'This question was already asked.', 'and the same signature works only once'
);
delete from public.conversations as c
where c.id = (select m.conversation_id from public.messages as m where m.id = (select r.id from request as r));
select throws_ok(
  $$select public.chat_begin(r.id, pg_temp.seconds_ago(0), r.payload,
    pg_temp.sign('chat_begin', r.id, r.payload)) from request as r$$,
  '55000', 'This question was already asked.', 'also after the chat was deleted'
);
select tests.clear_authentication();
select results_eq(
  $$select d.neurons, d.questions from private.chat_usage_days as d$$, $$select b.neurons + 50, b.questions + 1 from before as b$$,
  'it was reserved and counted once'
);
-- Start the rest of the file from the numbers it had before.
delete from private.chat_events as e where e.message_id = (select r.id from request as r);
update private.chat_usage_days as d set neurons = b.neurons, questions = b.questions from before as b;

-- ---------------------------------------------------------------------------
-- Only our web server saves answers
-- ---------------------------------------------------------------------------

select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), pg_temp.seconds_ago(0),
    '{"status": "answered", "content": "Refunds are double.", "neurons": 8000}', 'v1,made-up')$$,
  '42501', 'Only the web server can do this.', 'a member calling chat_finish by hand is refused'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), pg_temp.seconds_ago(0), '{"status": "answered"}', null)$$,
  '42501', 'Only the web server can do this.', 'so is a call with no signature'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), null, '{"status": "answered"}', 'v1,x')$$,
  '42501', 'Only the web server can do this.', 'and one with no time'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), pg_temp.seconds_ago(0), '{"status": "answered"}',
    pg_temp.sign('chat_finish', pg_temp.message('first'), '{"status": "answered"}', pg_temp.seconds_ago(0), 'whsec_d3Jvbmc='))$$,
  '42501', 'Only the web server can do this.', 'a signature made with another secret is refused'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('first'), pg_temp.seconds_ago(0), '{"status": "answered", "neurons": 0}',
    pg_temp.sign('chat_finish', pg_temp.message('first'), '{"status": "answered"}'))$$,
  '42501', 'Only the web server can do this.', 'changing a signed answer is refused'
);
select throws_ok(
  $$select public.chat_finish(pg_temp.message('second'), pg_temp.seconds_ago(0), '{"status": "answered"}',
    pg_temp.sign('chat_finish', pg_temp.message('first'), '{"status": "answered"}'))$$,
  '42501', 'Only the web server can do this.', 'a signature cannot be moved to another message'
);
select throws_ok(
  $$select pg_temp.finish('first', '{"status": "answered"}', 301)$$,
  '42501', 'Only the web server can do this.', 'a signature older than 5 minutes is refused'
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

-- A model that needs more than is reserved: the backup.
select tests.authenticate_as(tests.id('dee'));
select throws_ok(
  $$select public.chat_reserve(pg_temp.message('dee'), pg_temp.seconds_ago(0), '{"reserve": 1000}', 'v1,made-up')$$,
  '42501', 'Only the web server can do this.', 'a member calling chat_reserve by hand is refused'
);
select is(pg_temp.reserve('dee', 220), true, 'our web server can reserve more for the backup model');
select is(pg_temp.reserve('dee', 220), true, 'asking for the same again is fine');
select is(pg_temp.reserve('dee', 60), true, 'and so is asking for less');
select tests.clear_authentication();
select is(
  (select d.neurons from private.chat_usage_days as d), 281.500::numeric,
  'it counts once, on top of nothing: 50 became 220'
);
update private.chat_usage_days set neurons = 2900;
select tests.authenticate_as(tests.id('dee'));
select is(pg_temp.reserve('dee', 321), false, 'more than the share has left is refused');
select is(pg_temp.reserve('dee', 320), true, 'exactly what is left is fine');
select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$select pg_temp.reserve('first', 220)$$,
  '55000', 'This answer was already saved.', 'a finished answer cannot reserve anything'
);
select tests.clear_authentication();
select is((select d.neurons from private.chat_usage_days as d), 3000.000::numeric, 'signed-in people never go over their 3,000');

update private.chat_usage_days set neurons = 2950;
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
select is((select d.neurons from private.chat_usage_days as d), 3000.000::numeric, 'it reserved nothing');

-- ---------------------------------------------------------------------------
-- Limits per person and per workspace
-- ---------------------------------------------------------------------------

delete from private.chat_events;
update private.chat_usage_days set neurons = 0;

insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons, created_at)
select gen_random_uuid(), tests.id('ava'), 'members', tests.id('workspace_a'), (now() at time zone 'utc')::date, 0, now()
from generate_series(1, 19);
select tests.authenticate_as(tests.id('ava'));
select is(pg_temp.ask('twentieth', 'Question 20?'), 'go', 'the 20th question in an hour is fine');
select throws_ok(
  $$select pg_temp.ask('21', 'Question 21?')$$,
  'P0001', 'You can ask 20 questions an hour. Try again later.', 'the 21st is refused'
);

-- 60 a day counts every workspace the person is in, here one that is gone.
select tests.clear_authentication();
delete from private.chat_events;
insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons, created_at)
select gen_random_uuid(), tests.id('ava'), 'members', gen_random_uuid(), (now() at time zone 'utc')::date, 0, now() - interval '61 minutes'
from generate_series(1, 60);
select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$select pg_temp.ask('61', 'Question 61?')$$,
  'P0001', 'You can ask 60 questions a day.',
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
insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons, created_at)
select gen_random_uuid(), gen_random_uuid(), 'members', tests.id('workspace_a'), (now() at time zone 'utc')::date, 0, now()
from generate_series(1, 100);
select tests.authenticate_as(tests.id('ava'));
select throws_ok(
  $$select pg_temp.ask('101', 'Question 101?')$$,
  'P0001', 'This workspace has asked its 100 questions for today.',
  'a workspace can ask 100 questions a day'
);
select tests.authenticate_as(tests.id('ben'));
select is(
  pg_temp.ask('ben', 'And us?', null, tests.id('workspace_b')), 'go', 'which does not stop another workspace'
);

-- ---------------------------------------------------------------------------
-- One person's share of the day's budget
-- ---------------------------------------------------------------------------

-- What a refused question says, and the time that comes with it.
create function pg_temp.refusal(p_question text, p_workspace uuid default null)
returns text[]
language plpgsql
as $$
declare
  v_message text;
  v_detail text;
begin
  perform pg_temp.ask('refused', p_question, null, p_workspace);
  return null;
exception when raise_exception then
  get stacked diagnostics v_message = message_text, v_detail = pg_exception_detail;
  return array[v_message, v_detail];
end;
$$;

-- Ava used 500 neurons in her own workspace and 450 in another one.
select tests.clear_authentication();
select is(private.chat_person_daily_neurons(), 1000::numeric, 'one person can use 1,000 neurons a day');
delete from private.chat_events;
update private.chat_usage_days set neurons = 950;
insert into public.workspace_members (workspace_id, user_id, role)
values (tests.id('workspace_b'), tests.id('ava'), 'agent');
insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons, created_at, finished_at)
values
  (gen_random_uuid(), tests.id('ava'), 'members', tests.id('workspace_a'), (now() at time zone 'utc')::date, 500, now() - interval '2 hours', now()),
  (gen_random_uuid(), tests.id('ava'), 'members', tests.id('workspace_b'), (now() at time zone 'utc')::date, 450, now() - interval '2 hours', now());

select tests.authenticate_as(tests.id('ava'));
select is(
  pg_temp.ask('share', 'Is there room?', null, tests.id('workspace_b')), 'go',
  'a question that just fits the person''s share may go ahead'
);
select is(
  pg_temp.refusal('And now?'),
  array['Your last questions are still being answered. Try again in a minute.', ''],
  'what an open question holds counts too, in every workspace, and the person is told to wait for it'
);
select is(
  pg_temp.reserve('share', 220), true,
  'a question that has started can still switch to the backup, although that passes the person''s share'
);
select tests.clear_authentication();
update private.chat_usage_days set neurons = 3000;
select tests.authenticate_as(tests.id('ava'));
select is(pg_temp.reserve('share', 221), false, 'but never past the 3,000 for all signed-in people');
select lives_ok(
  $$select pg_temp.finish('share', '{"status": "answered", "content": "Yes.", "neurons": 50}')$$,
  'the answer is saved with what it really used'
);
select is(
  pg_temp.refusal('One more?', tests.id('workspace_a')),
  array[
    'You have used your share of today''s free AI allowance.',
    to_char((now() at time zone 'utc')::date + 1, 'YYYY-MM-DD') || 'T00:00:00Z'
  ],
  'with 1,000 used in two workspaces the next question is refused in the first, until 00:00 UTC'
);
select is(
  (pg_temp.refusal('One more?', tests.id('workspace_b')))[1],
  'You have used your share of today''s free AI allowance.',
  'and in the second'
);
select tests.clear_authentication();
select is(
  (select count(*) from private.chat_events as e where e.asker = tests.id('ava')::text), 3::bigint,
  'refused questions are not counted'
);
update private.chat_usage_days set neurons = 1000;
select tests.authenticate_as(tests.id('cal'));
select is(pg_temp.ask('colleague', 'May I?'), 'go', 'one person''s share does not stop a colleague');
select tests.authenticate_as(tests.id('ben'));
select is(
  pg_temp.ask('other', 'And I?', null, tests.id('workspace_b')), 'go', 'nor people in the other workspace'
);

-- An answer that got lost keeps its reservation. Waiting a minute won't help.
select tests.clear_authentication();
update private.chat_events set finished_at = null, created_at = now() - interval '3 minutes'
where message_id = pg_temp.message('share');
select tests.authenticate_as(tests.id('ava'));
select is(
  (pg_temp.refusal('One more?'))[1], 'You have used your share of today''s free AI allowance.',
  'a question that was never finished stays counted'
);

-- The share starts again at 00:00 UTC, wherever the person or the database is.
select tests.clear_authentication();
update private.chat_events set day = day - 1 where asker = tests.id('ava')::text;
select tests.authenticate_as(tests.id('ava'));
set local timezone to 'Pacific/Kiritimati'; -- 14 hours ahead
select is(pg_temp.ask('ahead', 'A new day?'), 'go', 'yesterday''s neurons don''t count today');
set local timezone to 'Etc/GMT+12'; -- 12 hours behind
select is(pg_temp.ask('behind', 'Still a new day?'), 'go', 'in any time zone');
select tests.clear_authentication();
set local timezone to 'UTC';
select is(
  (select array_agg(distinct e.day) from private.chat_events as e
    where e.message_id in (pg_temp.message('ahead'), pg_temp.message('behind'))),
  array[current_date], 'because a day is a day in UTC'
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
insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons, created_at)
values (gen_random_uuid(), tests.id('ava'), 'members', tests.id('workspace_a'), current_date - 3, 0, now() - interval '3 days');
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
