-- Stage 4: chat. Conversations and messages, the limits on them, and the
-- functions that write them.
--
-- Who writes what:
--   1. The web server calls chat_begin. It checks every limit, reserves part
--      of the day's budget and saves the question.
--   2. The web server searches, asks the chat model and checks the answer. If
--      the backup model has to step in, chat_reserve reserves enough for it.
--   3. chat_finish saves the answer and what it really used.
--
-- All three run as the signed-in person, because the web app holds no Supabase
-- secret key. So a person could also call them by hand: save a made-up answer,
-- report 8,000 neurons, or reserve the whole day's budget without asking
-- anything, and switch the chat off for everyone. So each of them only accepts
-- a request signed by our web server.

-- ---------------------------------------------------------------------------
-- 1. Limits
-- ---------------------------------------------------------------------------

-- The "pro" numbers are placeholders until billing arrives in Stage 8.
create function private.chat_limits(p_plan text)
returns table (questions_per_hour integer, questions_per_day integer, workspace_questions_per_day integer)
language sql
immutable
set search_path = ''
as $$
  select l.questions_per_hour, l.questions_per_day, l.workspace_questions_per_day
  from (
    values
      ('free', 20, 60, 100),
      ('pro', 100, 500, 2000)
  ) as l (plan, questions_per_hour, questions_per_day, workspace_questions_per_day)
  where l.plan = p_plan;
$$;

comment on function private.chat_limits(text) is
  'Questions a person may ask per hour and per day (all their workspaces together), and a workspace per day.';

-- Cloudflare's free plan includes 10,000 neurons a day and then refuses every
-- request. The chat stops at 8,000. The rest is for the answer test and the
-- daily health check, which use the same account.
create function private.chat_daily_neurons()
returns numeric
language sql
immutable
set search_path = ''
as $$
  select 8000::numeric;
$$;

-- How much of that one person may use in a day, all their workspaces
-- together, so that a few people with very long documents can't use up the
-- day for everyone. Sixty normal questions use about 900. This is the only
-- place with the number.
--
-- Made for people who sign in. Visitors of the widget and the public demo
-- (Stage 5) need their own limits: see docs/running-costs.md.
create function private.chat_person_daily_neurons()
returns numeric
language sql
immutable
set search_path = ''
as $$
  select 1000::numeric;
$$;

revoke all on function private.chat_limits(text) from public, anon, authenticated;
revoke all on function private.chat_daily_neurons() from public, anon, authenticated;
revoke all on function private.chat_person_daily_neurons() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  created_by uuid not null references auth.users (id) on delete cascade,
  -- Where the chat happened. The website widget arrives in Stage 5.
  channel text not null default 'playground' check (channel in ('playground')),
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);

comment on table public.conversations is
  'One chat with the bot. Playground chats are private to the person who started them and deleted after 30 days.';

create index conversations_workspace_id_created_by_idx
  on public.conversations (workspace_id, created_by, last_message_at desc);
create index conversations_created_by_idx on public.conversations (created_by);
create index conversations_last_message_at_idx on public.conversations (last_message_at);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  -- The order within a chat. A question and its answer are saved at the same
  -- moment, so the time alone can't tell them apart.
  position bigint generated always as identity,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null default '' check (char_length(content) <= 8000),
  created_at timestamptz not null default now(),

  -- Everything below is only for answers.
  --   pending     the model is still working on it
  --   answered    a complete answer that passed every check
  --   incomplete  it stopped part-way, and the part that passed was kept
  --   refused     the bot said it isn't sure
  status text check (status in ('pending', 'answered', 'incomplete', 'refused')),
  -- Why it was refused or stopped. Stage 6 lists unanswered questions by this.
  reason text check (reason in ('low_score', 'not_covered', 'failed_check', 'budget', 'too_long', 'model_error')),
  -- What was searched for, when a follow-up question had to be rewritten.
  searched_for text check (char_length(searched_for) <= 500),
  -- The sources shown under the answer: document name, heading and pages, as
  -- they were then. Never the section's text, so a deleted document doesn't
  -- live on in old chats.
  sources jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  model text check (char_length(model) <= 100),
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  -- Part of output_tokens, not on top of them.
  thinking_tokens integer check (thinking_tokens >= 0),
  neurons numeric(10, 3) check (neurons >= 0),
  -- What the tokens would cost at the provider's list price. The free plan bills nothing.
  cost_usd numeric(12, 8) check (cost_usd >= 0),
  first_word_ms integer check (first_word_ms >= 0),
  total_ms integer check (total_ms >= 0),
  -- The best meaning match. Null when the embedding service couldn't be reached.
  best_similarity double precision,
  finished_at timestamptz,

  constraint messages_answers_have_a_status check ((role = 'assistant') = (status is not null)),
  constraint messages_reason_when_not_answered check (
    (reason is not null) = (status is not null and status in ('incomplete', 'refused'))
  )
);

comment on table public.messages is
  'Questions and answers. Written only by chat_begin and chat_finish; people can read their own.';

create index messages_workspace_id_created_at_idx on public.messages (workspace_id, created_at);
create index messages_conversation_id_position_idx on public.messages (conversation_id, position);
create index messages_pending_idx on public.messages (created_at) where status = 'pending';

-- One row per question, for the limits and so that a signature works only once. It
-- has no foreign keys: deleting a chat, or a whole workspace, must not give
-- anyone their questions back.
create table private.chat_events (
  message_id uuid primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  -- The day in UTC, because Cloudflare's allowance starts again at 00:00 UTC.
  day date not null,
  -- What it counts for in the day's budget: the reservation, then the real
  -- number. If the real number never arrives, the reservation stays counted.
  neurons numeric(10, 3) not null check (neurons >= 0),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create index chat_events_user_id_created_at_idx on private.chat_events (user_id, created_at);
create index chat_events_user_id_day_idx on private.chat_events (user_id, day);
create index chat_events_workspace_id_day_idx on private.chat_events (workspace_id, day);

-- The whole demo's use, one small row a day, kept as history.
create table private.chat_usage_days (
  day date primary key,
  neurons numeric(12, 3) not null default 0 check (neurons >= 0),
  questions integer not null default 0 check (questions >= 0)
);

alter table private.chat_events enable row level security;
alter table private.chat_usage_days enable row level security;

-- ---------------------------------------------------------------------------
-- 3. Who can see what
-- ---------------------------------------------------------------------------

revoke all on public.conversations from anon, authenticated;
revoke all on public.messages from anon, authenticated;
grant select, delete on public.conversations to authenticated;
grant select on public.messages to authenticated;

alter table public.conversations enable row level security;
alter table public.messages enable row level security;

create policy "conversations: people read their own"
  on public.conversations for select to authenticated
  using (created_by = (select auth.uid()) and workspace_id in (select private.my_workspace_ids()));

create policy "conversations: people delete their own"
  on public.conversations for delete to authenticated
  using (created_by = (select auth.uid()) and workspace_id in (select private.my_workspace_ids()));

-- The inner query runs as the reader, so the policy above decides.
create policy "messages: people read their own chats"
  on public.messages for select to authenticated
  using (
    workspace_id in (select private.my_workspace_ids())
    and conversation_id in (select c.id from public.conversations as c where c.created_by = (select auth.uid()))
  );

-- ---------------------------------------------------------------------------
-- 4. Only our web server
-- ---------------------------------------------------------------------------

-- p_payload is the exact text the web server signed, with CHAT_SIGNING_SECRET
-- and the Standard Webhooks scheme the ingest service uses. The function's
-- name and the message id are signed too, so a signature can't be used for
-- another function or moved to another message.
create function private.check_chat_signature(
  p_function text, p_message_id uuid, p_timestamp bigint, p_payload text, p_signature text, p_valid_seconds integer
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_secret text;
  v_expected text;
begin
  select s.decrypted_secret into v_secret from vault.decrypted_secrets as s where s.name = 'chat_signing_secret';
  if v_secret is null then
    raise exception 'chat_signing_secret is missing from Vault. See docs/setup.md.' using errcode = '55000';
  end if;

  v_expected := private.standard_webhook_headers(p_function || ':' || p_message_id, p_timestamp, p_payload, v_secret)
    ->> 'webhook-signature';
  -- Hashing both sides first means the time a comparison takes says nothing
  -- about how much of a guessed signature was right.
  if p_signature is null or p_payload is null or v_expected is null
    or extensions.digest(p_signature, 'sha256') <> extensions.digest(v_expected, 'sha256')
    or abs(extract(epoch from now()) - p_timestamp) > p_valid_seconds
  then
    raise exception 'Only the web server can do this.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function private.check_chat_signature(text, uuid, bigint, text, text, integer)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Asking a question
-- ---------------------------------------------------------------------------

-- The signed text names the person, the workspace, the chat, the question and
-- how much to reserve. It is valid for 60 seconds. The web server makes up
-- p_message_id, the id of the answer, and each id works only once.
create function public.chat_begin(p_message_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns table (conversation_id uuid, outcome text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user_id uuid := (select auth.uid());
  v_request jsonb;
  v_workspace_id uuid;
  v_question text;
  v_today date := (now() at time zone 'utc')::date;
  -- Goes along with every daily limit. The browser shows it in local time.
  v_next_day text := to_char(v_today + 1, 'YYYY-MM-DD"T00:00:00Z"');
  v_limits record;
  v_used numeric;
  v_person_used numeric;
  v_person_open numeric;
  v_reserved numeric;
  v_conversation_id uuid;
  v_outcome text := 'go';
begin
  perform private.check_chat_signature('chat_begin', p_message_id, p_timestamp, p_payload, p_signature, 60);
  v_request := p_payload::jsonb;
  -- A signature made for one person is no use to another.
  if v_user_id is null or (v_request ->> 'user_id')::uuid is distinct from v_user_id then
    raise exception 'Only the web server can do this.' using errcode = '42501';
  end if;
  v_workspace_id := (v_request ->> 'workspace_id')::uuid;
  v_conversation_id := (v_request ->> 'conversation_id')::uuid;
  v_question := btrim(coalesce(v_request ->> 'question', ''));
  v_reserved := (v_request ->> 'reserve')::numeric;

  if v_workspace_id is null or v_workspace_id not in (select private.my_workspace_ids()) then
    raise exception 'Workspace not found.' using errcode = 'P0001', hint = 'workspace_not_found';
  end if;
  if char_length(v_question) not between 1 and 500 then
    raise exception 'A question can be 1 to 500 characters.' using errcode = 'P0001', hint = 'question_length';
  end if;

  -- Far more than any question needs, so a bug can't reserve the whole day.
  if v_reserved is null or v_reserved not between 0 and 1000 then
    raise exception 'A question can reserve 0 to 1,000 neurons.' using errcode = '22023';
  end if;

  if v_conversation_id is not null and not exists (
    select 1 from public.conversations as c
    where c.id = v_conversation_id and c.workspace_id = v_workspace_id and c.created_by = v_user_id
  ) then
    raise exception 'This chat no longer exists. Start a new one.' using errcode = 'P0001', hint = 'chat_not_found';
  end if;

  -- Locks today's row until this transaction ends, so questions asked at the
  -- same moment are counted one after another and can't pass a limit together.
  insert into private.chat_usage_days as d (day) values (v_today)
  on conflict (day) do update set neurons = d.neurons
  returning d.neurons into v_used;

  if exists (select 1 from private.chat_events as e where e.message_id = p_message_id) then
    raise exception 'This question was already asked.' using errcode = '55000';
  end if;

  select l.* into v_limits
  from public.workspaces as w
  cross join lateral private.chat_limits(w.plan) as l
  where w.id = v_workspace_id;

  -- The daily limits come first: "try again later" would be wrong for
  -- somebody who can't ask again today.
  --
  -- One person's share of the day: what they used, plus what their open
  -- questions hold, plus what this one reserves. chat_reserve doesn't check
  -- it, so a question that has started can always switch to the backup.
  select
    coalesce(sum(e.neurons), 0),
    -- An answer takes 90 seconds at most. An older one that never finished
    -- was lost, and its reservation stays counted.
    coalesce(sum(e.neurons) filter (where e.finished_at is null and e.created_at > now() - interval '2 minutes'), 0)
  into v_person_used, v_person_open
  from private.chat_events as e
  where e.user_id = v_user_id and e.day = v_today;
  if v_person_used + v_reserved > private.chat_person_daily_neurons() then
    if v_person_used - v_person_open + v_reserved <= private.chat_person_daily_neurons() then
      raise exception 'Your last questions are still being answered. Try again in a minute.'
        using errcode = 'P0001', hint = 'chat_questions_open';
    end if;
    raise exception 'You have used your share of today''s free AI allowance.'
      using errcode = 'P0001', hint = 'quota_chat_neurons', detail = v_next_day;
  end if;

  if (
    select count(*) from private.chat_events as e where e.user_id = v_user_id and e.day = v_today
  ) >= v_limits.questions_per_day then
    raise exception 'You can ask % questions a day.', v_limits.questions_per_day
      using errcode = 'P0001', hint = 'quota_chat_day', detail = v_next_day;
  end if;
  if (
    select count(*) from private.chat_events as e where e.workspace_id = v_workspace_id and e.day = v_today
  ) >= v_limits.workspace_questions_per_day then
    raise exception 'This workspace has asked its % questions for today.', v_limits.workspace_questions_per_day
      using errcode = 'P0001', hint = 'quota_chat_workspace', detail = v_next_day;
  end if;
  if (
    select count(*) from private.chat_events as e
    where e.user_id = v_user_id and e.created_at > now() - interval '1 hour'
  ) >= v_limits.questions_per_hour then
    raise exception 'You can ask % questions an hour. Try again later.', v_limits.questions_per_hour
      using errcode = 'P0001', hint = 'quota_chat_hour';
  end if;

  if v_used + v_reserved > private.chat_daily_neurons() then
    v_outcome := 'budget';
    v_reserved := 0;
  end if;

  if v_conversation_id is null then
    insert into public.conversations as c (workspace_id, created_by)
    values (v_workspace_id, v_user_id)
    returning c.id into v_conversation_id;
  else
    update public.conversations as c set last_message_at = now() where c.id = v_conversation_id;
  end if;

  insert into public.messages (workspace_id, conversation_id, role, content)
  values (v_workspace_id, v_conversation_id, 'user', v_question);

  -- With no budget left the question is still saved, with the reason, so it
  -- shows up among the unanswered questions.
  insert into public.messages (id, workspace_id, conversation_id, role, status, reason, finished_at)
  values (
    p_message_id, v_workspace_id, v_conversation_id, 'assistant',
    case v_outcome when 'go' then 'pending' else 'refused' end,
    case v_outcome when 'go' then null else 'budget' end,
    case v_outcome when 'go' then null else now() end
  );

  insert into private.chat_events (message_id, user_id, workspace_id, day, neurons, finished_at)
  values (
    p_message_id, v_user_id, v_workspace_id, v_today, v_reserved,
    case v_outcome when 'go' then null else now() end
  );

  update private.chat_usage_days as d
  set neurons = d.neurons + v_reserved, questions = d.questions + 1
  where d.day = v_today;

  return query select v_conversation_id, v_outcome;
end;
$$;

comment on function public.chat_begin(uuid, bigint, text, text) is
  'Checks every chat limit, reserves part of the day''s budget and saves the question, once, and only when our web server signed it.';

-- Reserves more for a question that is still being answered, before the web
-- server calls a model that can use more than is reserved. False when the
-- day's budget has no room for it. It sets a total and doesn't add to it, so
-- the same request twice changes nothing. A person's own daily limit is not
-- checked again, or they would lose an answer half-way.
create function public.chat_reserve(p_message_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event private.chat_events;
  v_neurons numeric;
begin
  perform private.check_chat_signature('chat_reserve', p_message_id, p_timestamp, p_payload, p_signature, 60);
  v_neurons := (p_payload::jsonb ->> 'reserve')::numeric;
  if v_neurons is null or v_neurons not between 0 and 1000 then
    raise exception 'A question can reserve 0 to 1,000 neurons.' using errcode = '22023';
  end if;

  select e.* into v_event from private.chat_events as e
  where e.message_id = p_message_id and e.finished_at is null
  for update;
  if not found then
    raise exception 'This answer was already saved.' using errcode = '55000';
  end if;
  if v_neurons <= v_event.neurons then
    return true;
  end if;

  update private.chat_usage_days as d
  set neurons = d.neurons - v_event.neurons + v_neurons
  where d.day = v_event.day and d.neurons - v_event.neurons + v_neurons <= private.chat_daily_neurons();
  if not found then
    return false;
  end if;
  update private.chat_events as e set neurons = v_neurons where e.message_id = p_message_id;
  return true;
end;
$$;

comment on function public.chat_reserve(uuid, bigint, text, text) is
  'Raises what a question has reserved, before a model that needs more is called. Only when our web server signed it.';

-- ---------------------------------------------------------------------------
-- 6. Saving the answer
-- ---------------------------------------------------------------------------

-- The signature is valid for 5 minutes, so a slow second try still counts.
create function public.chat_finish(p_message_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event private.chat_events;
  v_answer jsonb;
  v_neurons numeric;
begin
  perform private.check_chat_signature('chat_finish', p_message_id, p_timestamp, p_payload, p_signature, 300);

  -- Whoever gets the row first saves the answer. A second call finds nothing.
  update private.chat_events as e
  set finished_at = now()
  where e.message_id = p_message_id and e.finished_at is null
  returning e.* into v_event;
  if not found then
    raise exception 'This answer was already saved.' using errcode = '55000';
  end if;

  v_answer := p_payload::jsonb;
  -- No usage came back (the connection broke): keep what was reserved.
  v_neurons := coalesce((v_answer ->> 'neurons')::numeric, v_event.neurons);

  update private.chat_usage_days as d
  set neurons = greatest(d.neurons - v_event.neurons + v_neurons, 0)
  where d.day = v_event.day;
  update private.chat_events as e set neurons = v_neurons where e.message_id = p_message_id;

  -- Changes nothing when the chat was deleted in the meantime. The budget
  -- above still counts what was used.
  update public.messages as m
  set status = v_answer ->> 'status',
      reason = v_answer ->> 'reason',
      content = coalesce(v_answer ->> 'content', ''),
      searched_for = v_answer ->> 'searched_for',
      sources = coalesce(v_answer -> 'sources', '[]'::jsonb),
      model = v_answer ->> 'model',
      input_tokens = (v_answer ->> 'input_tokens')::integer,
      output_tokens = (v_answer ->> 'output_tokens')::integer,
      thinking_tokens = (v_answer ->> 'thinking_tokens')::integer,
      neurons = v_neurons,
      cost_usd = (v_answer ->> 'cost_usd')::numeric,
      first_word_ms = (v_answer ->> 'first_word_ms')::integer,
      total_ms = (v_answer ->> 'total_ms')::integer,
      best_similarity = (v_answer ->> 'best_similarity')::double precision,
      finished_at = now()
  where m.id = p_message_id;
end;
$$;

comment on function public.chat_finish(uuid, bigint, text, text) is
  'Saves an answer and its real usage, once, and only when our web server signed it.';

revoke all on function public.chat_begin(uuid, bigint, text, text) from public, anon, service_role;
revoke all on function public.chat_reserve(uuid, bigint, text, text) from public, anon, service_role;
revoke all on function public.chat_finish(uuid, bigint, text, text) from public, anon, service_role;
grant execute on function public.chat_begin(uuid, bigint, text, text) to authenticated;
grant execute on function public.chat_reserve(uuid, bigint, text, text) to authenticated;
grant execute on function public.chat_finish(uuid, bigint, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Cleaning up
-- ---------------------------------------------------------------------------

create function private.clean_up_chats()
returns void
language plpgsql
set search_path = ''
as $$
begin
  -- An answer takes a minute at most. One still pending after 10 was lost,
  -- for example in a redeploy. Its reservation stays counted.
  update public.messages as m
  set status = 'refused', reason = 'model_error', finished_at = now()
  where m.status = 'pending' and m.created_at < now() - interval '10 minutes';

  delete from public.conversations as c where c.last_message_at < now() - interval '30 days';
  delete from private.chat_events as e where e.created_at < now() - interval '2 days';
end;
$$;

revoke all on function private.clean_up_chats() from public, anon, authenticated;

select cron.schedule('chat-clean-up', '23 * * * *', 'select private.clean_up_chats()');
