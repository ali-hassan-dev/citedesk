-- Stage 5: the chat on a business's own website.
--
-- Visitors have no account. Until now "anon", the role of everyone who isn't
-- signed in, could call none of our functions. It can now call seven, all
-- named widget_*, and each one first checks that our web server signed the
-- request (see private.check_chat_signature). Everything a function acts on
-- (the workspace, the visitor, the chat, the amount) comes from that signed
-- text and never from the caller.
--
-- The budget rules exist once, in private functions that the Playground and
-- the widget both use:
--   private.open_question    checks every limit, reserves, saves the question
--   private.raise_reservation reserves more, before the backup model is called
--   private.save_answer      saves the answer and what it really used

-- ---------------------------------------------------------------------------
-- 1. Three shares of the day's free AI allowance
-- ---------------------------------------------------------------------------

-- Cloudflare's free plan includes 10,000 neurons a day. The chat uses at most
-- 8,000, in three fixed shares, so nobody can take from anybody else: a
-- stranger's widget can't close our demo shop, and visitors can't close the
-- Playground. Every number is only here.
--
--   questions          a question that search refuses costs no neurons, but
--                      still uses computing time, so visitors' are counted
--   workspace_neurons  the most one workspace may take from the share
create function private.chat_shares()
returns table (share text, neurons numeric, questions integer, workspace_neurons numeric)
language sql
immutable
set search_path = ''
as $$
  select s.share, s.neurons, s.questions, s.workspace_neurons
  from (
    values
      ('demo', 4000::numeric, 400, null::numeric),
      ('widgets', 1000, 100, 500),
      ('members', 3000, null, null)
  ) as s (share, neurons, questions, workspace_neurons);
$$;

comment on function private.chat_shares() is
  'Neurons and questions a day for our demo shop, all other widgets together, and all signed-in people together.';

-- The shares replace it: together they are the 8,000.
drop function private.chat_daily_neurons();

-- One visitor, counted by a scrambled internet address.
create function private.visitor_limits()
returns table (questions_per_hour integer, questions_per_day integer, neurons_per_day numeric)
language sql
immutable
set search_path = ''
as $$
  select 10, 20, 400::numeric;
$$;

-- The workspaces that use the demo share. No function writes to this table,
-- so only a migration or the project's owner, in the SQL editor, can add one.
create table private.demo_workspaces (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  added_at timestamptz not null default now()
);

alter table private.demo_workspaces enable row level security;
revoke all on private.demo_workspaces from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------

-- Exact addresses, such as https://www.shop.com. An address on this computer
-- (localhost) works too, for trying it out, when the owner adds it.
create function private.are_site_addresses(p_sites text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select cardinality(p_sites) <= 5 and coalesce(bool_and(coalesce(
    char_length(s.site) <= 200 and (
      s.site ~ '^https://[a-z0-9-]+(\.[a-z0-9-]+)+(:[0-9]{1,5})?$'
      or s.site ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$'
    ), false
  )), true)
  from unnest(p_sites) as s (site);
$$;

create table public.widgets (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  -- Goes into the shop's page, so everybody can see it. It only says which
  -- workspace is meant. "wk_" and not "pk_live_", which is what Stripe uses.
  public_key text not null unique default 'wk_' || encode(extensions.gen_random_bytes(16), 'hex')
    check (public_key ~ '^wk_[0-9a-f]{32}$'),
  enabled boolean not null default false,
  bot_name text not null check (bot_name = btrim(bot_name) and char_length(bot_name) between 1 and 40),
  greeting text not null default 'Hi! What would you like to know?'
    check (greeting = btrim(greeting) and char_length(greeting) between 1 and 200),
  color text not null default '#18181b' check (color ~ '^#[0-9a-f]{6}$'),
  sites text[] not null default '{}' check (private.are_site_addresses(sites)),
  -- When somebody ticked "Visitors will be able to read parts of these
  -- documents". Without it the widget can't be switched on.
  documents_public_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint widgets_on_needs_the_tick check (not enabled or documents_public_at is not null)
);

comment on table public.widgets is 'One chat widget per workspace: how it looks, and the websites it may run on.';

create trigger widgets_set_updated_at
  before update on public.widgets
  for each row execute function private.set_updated_at();

-- Up to three questions shown as buttons when the chat opens. Their checked
-- answers are saved and reused, so they cost nothing and appear at once.
create table public.widget_starters (
  workspace_id uuid not null references public.widgets (workspace_id) on delete cascade,
  position smallint not null check (position between 1 and 3),
  question text not null check (question = btrim(question) and char_length(question) between 1 and 120),
  answer text check (char_length(answer) between 1 and 8000),
  sources jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  answered_at timestamptz,
  -- Only an answer that was asked for after this moment may be saved. It moves
  -- when the question or any document changes.
  fresh_from timestamptz not null default now(),
  primary key (workspace_id, position),
  constraint widget_starters_answered_together check ((answer is null) = (answered_at is null))
);

comment on table public.widget_starters is
  'Starter questions and their saved answers. Only private.save_answer fills in an answer.';

alter table public.conversations
  alter column created_by drop not null,
  -- The website the visitor was on.
  add column site text check (char_length(site) <= 200),
  drop constraint conversations_channel_check,
  add constraint conversations_channel_check check (channel in ('playground', 'widget')),
  add constraint conversations_belong_to_someone check (
    case channel
      when 'playground' then created_by is not null and site is null
      else created_by is null and site is not null
    end
  );

comment on table public.conversations is
  'One chat with the bot, in the Playground or on a website. Deleted 30 days after its last message.';

-- What proves that a chat is a visitor's own: a long random secret in their
-- browser. Only its SHA-256 hash is here, apart from the chat, so nobody who
-- can read chats can read it.
create table private.visitor_chats (
  conversation_id uuid primary key references public.conversations (id) on delete cascade,
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$')
);

alter table private.visitor_chats enable row level security;
revoke all on private.visitor_chats from public, anon, authenticated, service_role;

-- Who asked: a person's id, or a visitor's scrambled address (an HMAC with a
-- secret and the date, made by the web server). Deleted after 2 days.
alter table private.chat_events
  add column share text not null default 'members' check (share in ('demo', 'widgets', 'members')),
  add column asker text;
update private.chat_events set asker = user_id::text;
alter table private.chat_events
  alter column share drop default,
  alter column asker set not null,
  drop column user_id;

create index chat_events_asker_created_at_idx on private.chat_events (asker, created_at);
create index chat_events_asker_day_idx on private.chat_events (asker, day);

-- One row a day for each share. Everything so far was asked by members.
alter table private.chat_usage_days
  add column share text not null default 'members' check (share in ('demo', 'widgets', 'members'));
alter table private.chat_usage_days
  alter column share drop default,
  drop constraint chat_usage_days_pkey,
  add primary key (day, share);

-- ---------------------------------------------------------------------------
-- 3. Who can see and change the widget's settings
-- ---------------------------------------------------------------------------

revoke all on public.widgets from anon, authenticated;
revoke all on public.widget_starters from anon, authenticated;

grant select on public.widgets to authenticated;
grant insert (workspace_id, bot_name) on public.widgets to authenticated;
grant update (enabled, bot_name, greeting, color, sites, documents_public_at) on public.widgets to authenticated;

grant select, delete on public.widget_starters to authenticated;
grant insert (workspace_id, position, question) on public.widget_starters to authenticated;
grant update (question) on public.widget_starters to authenticated;

alter table public.widgets enable row level security;
alter table public.widget_starters enable row level security;

create policy "widgets: members can read"
  on public.widgets for select to authenticated
  using (workspace_id in (select private.my_workspace_ids()));

create policy "widgets: owners and admins can create"
  on public.widgets for insert to authenticated
  with check (workspace_id in (select private.my_workspace_ids('{owner,admin}')));

create policy "widgets: owners and admins can change"
  on public.widgets for update to authenticated
  using (workspace_id in (select private.my_workspace_ids('{owner,admin}')))
  with check (workspace_id in (select private.my_workspace_ids('{owner,admin}')));

create policy "starters: members can read"
  on public.widget_starters for select to authenticated
  using (workspace_id in (select private.my_workspace_ids()));

create policy "starters: owners and admins can add"
  on public.widget_starters for insert to authenticated
  with check (workspace_id in (select private.my_workspace_ids('{owner,admin}')));

create policy "starters: owners and admins can change"
  on public.widget_starters for update to authenticated
  using (workspace_id in (select private.my_workspace_ids('{owner,admin}')))
  with check (workspace_id in (select private.my_workspace_ids('{owner,admin}')));

create policy "starters: owners and admins can remove"
  on public.widget_starters for delete to authenticated
  using (workspace_id in (select private.my_workspace_ids('{owner,admin}')));

-- ---------------------------------------------------------------------------
-- 4. Saved answers are dropped as soon as they could be out of date
-- ---------------------------------------------------------------------------

create function private.reset_changed_starter()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.answer := null;
  new.sources := '[]'::jsonb;
  new.answered_at := null;
  new.fresh_from := now();
  return new;
end;
$$;

create trigger widget_starters_new_question
  before update of question on public.widget_starters
  for each row when (old.question is distinct from new.question)
  execute function private.reset_changed_starter();

-- What the bot reads changes when a document's live index changes (it was
-- added, re-indexed or fetched again) or an indexed document is deleted.
--
-- A question asked while this change is still being saved reads the old text.
-- Five seconds is far longer than such a change takes, so no answer from the
-- old text can be kept.
create function private.drop_saved_answers()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.widget_starters as s
  set answer = null, sources = '[]'::jsonb, answered_at = null, fresh_from = clock_timestamp() + interval '5 seconds'
  where s.workspace_id = old.workspace_id
    -- When the whole workspace is being deleted, the widget may be gone already.
    and exists (select 1 from public.widgets as w where w.workspace_id = old.workspace_id);
  return null;
end;
$$;

create trigger documents_drop_saved_answers_on_change
  after update on public.documents
  for each row when (old.active_run_id is distinct from new.active_run_id)
  execute function private.drop_saved_answers();

create trigger documents_drop_saved_answers_on_delete
  after delete on public.documents
  for each row when (old.active_run_id is not null)
  execute function private.drop_saved_answers();

-- ---------------------------------------------------------------------------
-- 5. The budget rules, once, for the Playground and the widget
-- ---------------------------------------------------------------------------

-- Is there room in the share, and in what one workspace may take from it?
create function private.share_has_room(p_share text, p_workspace_id uuid, p_day date, p_reserve numeric)
returns boolean
language sql
stable
set search_path = ''
as $$
  select
    coalesce((
      select d.neurons from private.chat_usage_days as d where d.day = p_day and d.share = p_share
    ), 0) + p_reserve <= s.neurons
    and (
      s.workspace_neurons is null
      or coalesce((
        select sum(e.neurons) from private.chat_events as e
        where e.workspace_id = p_workspace_id and e.day = p_day and e.share = p_share
      ), 0) + p_reserve <= s.workspace_neurons
    )
  from private.chat_shares() as s
  where s.share = p_share;
$$;

-- Checks every limit, reserves neurons and saves the question with an empty
-- answer. The caller has checked who is asking and that the chat is theirs.
-- Returns 'go', or 'budget' when the share is used up.
create function private.open_question(
  p_message_id uuid,
  p_workspace_id uuid,
  p_conversation_id uuid,
  p_question text,
  p_reserve numeric,
  p_share text,
  p_asker text,
  p_asker_per_hour integer,
  p_asker_per_day integer,
  p_asker_neurons numeric,
  p_workspace_per_day integer default null
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_question text := btrim(coalesce(p_question, ''));
  v_today date := (now() at time zone 'utc')::date;
  -- Goes along with every daily limit. The browser shows it in local time.
  v_next_day text := to_char(v_today + 1, 'YYYY-MM-DD"T00:00:00Z"');
  v_share_questions integer;
  v_max_share_questions integer;
  v_used numeric;
  v_open numeric;
  v_has_room boolean;
begin
  if char_length(v_question) not between 1 and 500 then
    raise exception 'A question can be 1 to 500 characters.' using errcode = 'P0001', hint = 'question_length';
  end if;
  -- Far more than any question needs, so a bug can't reserve the whole day.
  if p_reserve is null or p_reserve not between 0 and 1000 then
    raise exception 'A question can reserve 0 to 1,000 neurons.' using errcode = '22023';
  end if;

  -- Locks the share's row for today until this transaction ends, so questions
  -- asked at the same moment are counted one after another and can't pass a
  -- limit together.
  insert into private.chat_usage_days as d (day, share) values (v_today, p_share)
  on conflict (day, share) do update set neurons = d.neurons
  returning d.questions into v_share_questions;

  if exists (select 1 from private.chat_events as e where e.message_id = p_message_id) then
    raise exception 'This question was already asked.' using errcode = '55000';
  end if;

  -- The daily limits come first: "try again later" would be wrong for
  -- somebody who can't ask again today.
  --
  -- One person's or visitor's part: what they used, plus what their open
  -- questions hold, plus what this one reserves.
  select
    coalesce(sum(e.neurons), 0),
    -- An answer takes 90 seconds at most. An older one that never finished
    -- was lost, and its reservation stays counted.
    coalesce(sum(e.neurons) filter (where e.finished_at is null and e.created_at > now() - interval '2 minutes'), 0)
  into v_used, v_open
  from private.chat_events as e
  where e.asker = p_asker and e.day = v_today;
  if v_used + p_reserve > p_asker_neurons then
    if v_used - v_open + p_reserve <= p_asker_neurons then
      raise exception 'Your last questions are still being answered. Try again in a minute.'
        using errcode = 'P0001', hint = 'chat_questions_open';
    end if;
    raise exception '%', case p_share
        when 'members' then 'You have used your share of today''s free AI allowance.'
        else 'You have asked as much as one visitor can today.'
      end
      using errcode = 'P0001', hint = 'quota_chat_neurons', detail = v_next_day;
  end if;

  if (
    select count(*) from private.chat_events as e where e.asker = p_asker and e.day = v_today
  ) >= p_asker_per_day then
    raise exception 'You can ask % questions a day.', p_asker_per_day
      using errcode = 'P0001', hint = 'quota_chat_day', detail = v_next_day;
  end if;
  if p_workspace_per_day is not null and (
    select count(*) from private.chat_events as e
    where e.workspace_id = p_workspace_id and e.day = v_today and e.share = p_share
  ) >= p_workspace_per_day then
    raise exception 'This workspace has asked its % questions for today.', p_workspace_per_day
      using errcode = 'P0001', hint = 'quota_chat_workspace', detail = v_next_day;
  end if;
  select s.questions into v_max_share_questions from private.chat_shares() as s where s.share = p_share;
  if v_share_questions >= v_max_share_questions then
    raise exception 'The assistant has answered all it can for today.'
      using errcode = 'P0001', hint = 'quota_chat_share', detail = v_next_day;
  end if;
  if (
    select count(*) from private.chat_events as e
    where e.asker = p_asker and e.created_at > now() - interval '1 hour'
  ) >= p_asker_per_hour then
    raise exception 'You can ask % questions an hour. Try again later.', p_asker_per_hour
      using errcode = 'P0001', hint = 'quota_chat_hour';
  end if;

  v_has_room := private.share_has_room(p_share, p_workspace_id, v_today, p_reserve);

  update public.conversations as c set last_message_at = now() where c.id = p_conversation_id;
  insert into public.messages (workspace_id, conversation_id, role, content)
  values (p_workspace_id, p_conversation_id, 'user', v_question);

  -- With no budget left the question is still saved, with the reason, so it
  -- shows up among the unanswered questions.
  insert into public.messages (id, workspace_id, conversation_id, role, status, reason, finished_at)
  values (
    p_message_id, p_workspace_id, p_conversation_id, 'assistant',
    case when v_has_room then 'pending' else 'refused' end,
    case when v_has_room then null else 'budget' end,
    case when v_has_room then null else now() end
  );
  insert into private.chat_events (message_id, asker, workspace_id, share, day, neurons, finished_at)
  values (
    p_message_id, p_asker, p_workspace_id, p_share, v_today,
    case when v_has_room then p_reserve else 0 end,
    case when v_has_room then null else now() end
  );
  update private.chat_usage_days as d
  set neurons = d.neurons + case when v_has_room then p_reserve else 0 end, questions = d.questions + 1
  where d.day = v_today and d.share = p_share;

  return case when v_has_room then 'go' else 'budget' end;
end;
$$;

-- Reserves more for a question that is still being answered, before the web
-- server calls a model that can use more than is reserved. False when the
-- share has no room for it. It sets a total and doesn't add to it, so the
-- same request twice changes nothing. Only the share is checked again, not
-- the limits of the person, visitor or workspace, or they would lose an
-- answer half-way.
create function private.raise_reservation(p_message_id uuid, p_neurons numeric, p_visitor boolean)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_event private.chat_events;
begin
  if p_neurons is null or p_neurons not between 0 and 1000 then
    raise exception 'A question can reserve 0 to 1,000 neurons.' using errcode = '22023';
  end if;

  select e.* into v_event from private.chat_events as e
  where e.message_id = p_message_id and e.finished_at is null and (e.share <> 'members') = p_visitor
  for update;
  if not found then
    raise exception 'This answer was already saved.' using errcode = '55000';
  end if;
  if p_neurons <= v_event.neurons then
    return true;
  end if;

  update private.chat_usage_days as d
  set neurons = d.neurons - v_event.neurons + p_neurons
  from private.chat_shares() as s
  where d.day = v_event.day and d.share = v_event.share and s.share = v_event.share
    and d.neurons - v_event.neurons + p_neurons <= s.neurons;
  if not found then
    return false;
  end if;
  update private.chat_events as e set neurons = p_neurons where e.message_id = p_message_id;
  return true;
end;
$$;

create function private.save_answer(p_message_id uuid, p_answer jsonb, p_visitor boolean)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_event private.chat_events;
  v_neurons numeric;
  v_message public.messages;
  v_before text[];
begin
  -- Whoever gets the row first saves the answer. A second call finds nothing.
  update private.chat_events as e
  set finished_at = now()
  where e.message_id = p_message_id and e.finished_at is null and (e.share <> 'members') = p_visitor
  returning e.* into v_event;
  if not found then
    raise exception 'This answer was already saved.' using errcode = '55000';
  end if;

  -- No usage came back (the connection broke): keep what was reserved.
  v_neurons := coalesce((p_answer ->> 'neurons')::numeric, v_event.neurons);

  update private.chat_usage_days as d
  set neurons = greatest(d.neurons - v_event.neurons + v_neurons, 0)
  where d.day = v_event.day and d.share = v_event.share;
  update private.chat_events as e set neurons = v_neurons where e.message_id = p_message_id;

  -- Changes nothing when the chat was deleted in the meantime. The budget
  -- above still counts what was used.
  update public.messages as m
  set status = p_answer ->> 'status',
      reason = p_answer ->> 'reason',
      content = coalesce(p_answer ->> 'content', ''),
      searched_for = p_answer ->> 'searched_for',
      sources = coalesce(p_answer -> 'sources', '[]'::jsonb),
      model = p_answer ->> 'model',
      input_tokens = (p_answer ->> 'input_tokens')::integer,
      output_tokens = (p_answer ->> 'output_tokens')::integer,
      thinking_tokens = (p_answer ->> 'thinking_tokens')::integer,
      neurons = v_neurons,
      cost_usd = (p_answer ->> 'cost_usd')::numeric,
      first_word_ms = (p_answer ->> 'first_word_ms')::integer,
      total_ms = (p_answer ->> 'total_ms')::integer,
      best_similarity = (p_answer ->> 'best_similarity')::double precision,
      finished_at = now()
  where m.id = p_message_id
  returning m.* into v_message;

  -- A complete answer to a starter question is kept and reused. Only when it
  -- was the first question in its chat, so nothing said earlier shaped it.
  if v_message.status = 'answered' and v_message.content <> '' then
    select array_agg(m.content order by m.position) into v_before
    from public.messages as m
    where m.conversation_id = v_message.conversation_id and m.position < v_message.position;
    if cardinality(v_before) = 1 then
      update public.widget_starters as s
      set answer = v_message.content, sources = v_message.sources, answered_at = now()
      where s.workspace_id = v_message.workspace_id
        and s.question = v_before[1]
        and s.answer is null
        and s.fresh_from <= v_message.created_at;
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The Playground, on the shared rules. What the web app calls is unchanged.
-- ---------------------------------------------------------------------------

create or replace function public.chat_begin(p_message_id uuid, p_timestamp bigint, p_payload text, p_signature text)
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
  v_conversation_id uuid;
  v_limits record;
begin
  perform private.check_chat_signature('chat_begin', p_message_id, p_timestamp, p_payload, p_signature, 60);
  v_request := p_payload::jsonb;
  -- A signature made for one person is no use to another.
  if v_user_id is null or (v_request ->> 'user_id')::uuid is distinct from v_user_id then
    raise exception 'Only the web server can do this.' using errcode = '42501';
  end if;
  v_workspace_id := (v_request ->> 'workspace_id')::uuid;
  v_conversation_id := (v_request ->> 'conversation_id')::uuid;

  if v_workspace_id is null or v_workspace_id not in (select private.my_workspace_ids()) then
    raise exception 'Workspace not found.' using errcode = 'P0001', hint = 'workspace_not_found';
  end if;

  if v_conversation_id is null then
    insert into public.conversations as c (workspace_id, created_by)
    values (v_workspace_id, v_user_id)
    returning c.id into v_conversation_id;
  elsif not exists (
    select 1 from public.conversations as c
    where c.id = v_conversation_id and c.workspace_id = v_workspace_id and c.created_by = v_user_id
  ) then
    raise exception 'This chat no longer exists. Start a new one.' using errcode = 'P0001', hint = 'chat_not_found';
  end if;

  select l.* into v_limits
  from public.workspaces as w
  cross join lateral private.chat_limits(w.plan) as l
  where w.id = v_workspace_id;

  return query select v_conversation_id, private.open_question(
    p_message_id, v_workspace_id, v_conversation_id, v_request ->> 'question', (v_request ->> 'reserve')::numeric,
    'members', v_user_id::text,
    v_limits.questions_per_hour, v_limits.questions_per_day, private.chat_person_daily_neurons(),
    v_limits.workspace_questions_per_day
  );
end;
$$;

create or replace function public.chat_reserve(p_message_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.check_chat_signature('chat_reserve', p_message_id, p_timestamp, p_payload, p_signature, 60);
  return private.raise_reservation(p_message_id, (p_payload::jsonb ->> 'reserve')::numeric, false);
end;
$$;

-- The signature is valid for 5 minutes, so a slow second try still counts.
create or replace function public.chat_finish(p_message_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.check_chat_signature('chat_finish', p_message_id, p_timestamp, p_payload, p_signature, 300);
  perform private.save_answer(p_message_id, p_payload::jsonb, false);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Search: one body for members and for visitors
-- ---------------------------------------------------------------------------

-- public.search_chunks skips its membership check when nobody is signed in,
-- because the ingest service's eval calls it that way. So "anon" must never
-- be allowed to call it. Visitors' questions go through widget_search, which
-- takes the workspace from the signed text.
create function private.search_workspace(
  p_workspace_id uuid, p_query_embedding extensions.halfvec(384), p_query_text text, p_k integer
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
stable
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

  return query
  select * from private.search_chunks_core(
    p_workspace_id, p_query_embedding, p_query_text, p_k, private.current_embedding_model(),
    -- Without an embedding, matching the question's words is the best it can do.
    p_keywords => case when p_query_embedding is null then 'words' else 'exact' end
  );
end;
$$;

create or replace function public.search_chunks(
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
  if (select auth.uid()) is not null then
    if p_workspace_id not in (select private.my_workspace_ids()) then
      raise exception 'Workspace not found.' using errcode = 'P0001', hint = 'workspace_not_found';
    end if;
    perform private.note_search(p_workspace_id);
  end if;
  return query select * from private.search_workspace(p_workspace_id, p_query_embedding, p_query_text, p_k);
end;
$$;

revoke all on function private.search_workspace(uuid, extensions.halfvec, text, integer) from public, anon;
grant execute on function private.search_workspace(uuid, extensions.halfvec, text, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. What visitors reach, through our web server only
-- ---------------------------------------------------------------------------

-- The workspace whose widget this is. Refuses when the widget is off or the
-- website isn't on its list, so both take effect with the next question.
create function private.open_widget(p_key text, p_site text)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_workspace_id uuid;
begin
  select w.workspace_id into v_workspace_id
  from public.widgets as w
  where w.public_key = p_key and w.enabled and p_site = any (w.sites);
  if not found then
    raise exception 'This chat is switched off.' using errcode = 'P0001', hint = 'widget_off';
  end if;
  return v_workspace_id;
end;
$$;

create function private.is_visitors_chat(p_workspace_id uuid, p_conversation_id uuid, p_secret_hash text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.conversations as c
    join private.visitor_chats as v on v.conversation_id = c.id
    where c.id = p_conversation_id and c.workspace_id = p_workspace_id and c.channel = 'widget'
      and v.secret_hash = p_secret_hash
  );
$$;

create function private.widget_share(p_workspace_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when exists (select 1 from private.demo_workspaces as d where d.workspace_id = p_workspace_id) then 'demo'
    else 'widgets'
  end;
$$;

-- Can visitors still ask today? Checks both limits of the share.
create function private.widget_has_room(p_workspace_id uuid, p_reserve numeric)
returns boolean
language sql
stable
set search_path = ''
as $$
  select
    private.share_has_room(s.share, p_workspace_id, t.today, p_reserve)
    and not exists (
      select 1 from private.chat_usage_days as d
      where d.day = t.today and d.share = s.share and d.questions >= s.questions
    )
  from (select (now() at time zone 'utc')::date as today) as t
  join private.chat_shares() as s on s.share = private.widget_share(p_workspace_id);
$$;

-- How the widget looks, and whether the website may use it. No row when the
-- key is unknown or the widget is off.
create function public.widget_settings(p_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns table (
  bot_name text, greeting text, color text, site_allowed boolean, has_room boolean, starters jsonb
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request jsonb;
begin
  perform private.check_chat_signature('widget_settings', p_id, p_timestamp, p_payload, p_signature, 60);
  v_request := p_payload::jsonb;

  return query
  select
    w.bot_name, w.greeting, w.color,
    coalesce(v_request ->> 'site' = any (w.sites), false),
    private.widget_has_room(w.workspace_id, (v_request ->> 'reserve')::numeric),
    coalesce((
      select jsonb_agg(
        jsonb_build_object('position', s.position, 'question', s.question, 'answer', s.answer, 'sources', s.sources)
        order by s.position
      )
      from public.widget_starters as s
      where s.workspace_id = w.workspace_id
    ), '[]'::jsonb)
  from public.widgets as w
  where w.public_key = v_request ->> 'key' and w.enabled;
end;
$$;

-- One question from a visitor. "earlier" holds the last six messages before
-- it, to complete a follow-up question with.
create function public.widget_begin(p_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns table (conversation_id uuid, workspace_id uuid, outcome text, earlier jsonb)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_request jsonb;
  v_workspace_id uuid;
  v_conversation_id uuid;
  v_secret_hash text;
  v_visitor text;
  v_limits record;
  v_starter integer;
  v_earlier jsonb;
begin
  perform private.check_chat_signature('widget_begin', p_id, p_timestamp, p_payload, p_signature, 60);
  v_request := p_payload::jsonb;
  v_workspace_id := private.open_widget(v_request ->> 'key', v_request ->> 'site');
  v_conversation_id := (v_request ->> 'conversation_id')::uuid;
  v_secret_hash := v_request ->> 'secret_hash';
  v_visitor := v_request ->> 'visitor';
  if v_visitor is null or v_visitor !~ '^[0-9a-f]{64}$' then
    raise exception 'A visitor is needed.' using errcode = '22023';
  end if;

  if v_conversation_id is null then
    insert into public.conversations as c (workspace_id, channel, site)
    values (v_workspace_id, 'widget', v_request ->> 'site')
    returning c.id into v_conversation_id;
    insert into private.visitor_chats (conversation_id, secret_hash) values (v_conversation_id, v_secret_hash);

    -- The starter questions this visitor already opened, copied from the
    -- saved answers, so the chat makes sense from its first line.
    for v_starter in
      select t.position::integer from jsonb_array_elements_text(coalesce(v_request -> 'starters', '[]'::jsonb))
        with ordinality as t (position, place)
      order by t.place limit 3
    loop
      insert into public.messages (workspace_id, conversation_id, role, content)
      select v_workspace_id, v_conversation_id, 'user', s.question
      from public.widget_starters as s
      where s.workspace_id = v_workspace_id and s.position = v_starter and s.answer is not null;
      insert into public.messages (workspace_id, conversation_id, role, status, content, sources, neurons, finished_at)
      select v_workspace_id, v_conversation_id, 'assistant', 'answered', s.answer, s.sources, 0, now()
      from public.widget_starters as s
      where s.workspace_id = v_workspace_id and s.position = v_starter and s.answer is not null;
    end loop;
  elsif not private.is_visitors_chat(v_workspace_id, v_conversation_id, v_secret_hash) then
    raise exception 'This chat no longer exists. Start a new one.' using errcode = 'P0001', hint = 'chat_not_found';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object('role', m.role, 'content', m.content, 'reason', m.reason) order by m.position
  ), '[]'::jsonb)
  into v_earlier
  from (
    select m.role, m.content, m.reason, m.position from public.messages as m
    where m.conversation_id = v_conversation_id
    order by m.position desc limit 6
  ) as m;

  select l.* into v_limits from private.visitor_limits() as l;
  return query select v_conversation_id, v_workspace_id, private.open_question(
    p_id, v_workspace_id, v_conversation_id, v_request ->> 'question', (v_request ->> 'reserve')::numeric,
    private.widget_share(v_workspace_id), v_visitor,
    v_limits.questions_per_hour, v_limits.questions_per_day, v_limits.neurons_per_day
  ), v_earlier;
end;
$$;

-- Searches for a question that is being answered right now, and only in the
-- workspace that our web server signed.
create function public.widget_search(p_id uuid, p_timestamp bigint, p_payload text, p_signature text)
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
security definer
set search_path = ''
as $$
declare
  v_request jsonb;
  v_workspace_id uuid;
begin
  perform private.check_chat_signature('widget_search', p_id, p_timestamp, p_payload, p_signature, 60);
  v_request := p_payload::jsonb;
  v_workspace_id := (v_request ->> 'workspace_id')::uuid;
  if not exists (
    select 1 from private.chat_events as e
    where e.message_id = p_id and e.workspace_id = v_workspace_id and e.share <> 'members' and e.finished_at is null
  ) then
    raise exception 'This question is not being answered.' using errcode = '55000';
  end if;

  return query select * from private.search_workspace(
    v_workspace_id, (v_request ->> 'embedding')::extensions.halfvec(384), v_request ->> 'text',
    (v_request ->> 'k')::integer
  );
end;
$$;

create function public.widget_reserve(p_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.check_chat_signature('widget_reserve', p_id, p_timestamp, p_payload, p_signature, 60);
  return private.raise_reservation(p_id, (p_payload::jsonb ->> 'reserve')::numeric, true);
end;
$$;

create function public.widget_finish(p_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.check_chat_signature('widget_finish', p_id, p_timestamp, p_payload, p_signature, 300);
  perform private.save_answer(p_id, p_payload::jsonb, true);
end;
$$;

-- A visitor's own chat, for example after they opened another page of the
-- shop while an answer was being written. The newest 50 messages.
create function public.widget_chat(p_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns table (
  id uuid, role text, content text, status text, reason text, searched_for text, sources jsonb
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_request jsonb;
  v_workspace_id uuid;
  v_conversation_id uuid;
begin
  perform private.check_chat_signature('widget_chat', p_id, p_timestamp, p_payload, p_signature, 60);
  v_request := p_payload::jsonb;
  v_workspace_id := private.open_widget(v_request ->> 'key', v_request ->> 'site');
  v_conversation_id := (v_request ->> 'conversation_id')::uuid;
  if not private.is_visitors_chat(v_workspace_id, v_conversation_id, v_request ->> 'secret_hash') then
    raise exception 'This chat no longer exists. Start a new one.' using errcode = 'P0001', hint = 'chat_not_found';
  end if;

  return query
  select n.id, n.role, n.content, n.status, n.reason, n.searched_for, n.sources
  from (
    select m.* from public.messages as m
    where m.conversation_id = v_conversation_id
    order by m.position desc limit 50
  ) as n
  order by n.position;
end;
$$;

-- The text of one source. Section ids are simple counting numbers, so a
-- visitor only gets a section that an answer in their own chat names, or a
-- saved starter answer, which every visitor can see.
create function public.widget_source(p_id uuid, p_timestamp bigint, p_payload text, p_signature text)
returns table (document_name text, heading text, content text, page_start integer, page_end integer)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_request jsonb;
  v_workspace_id uuid;
  v_conversation_id uuid;
  v_section_id bigint;
  v_named jsonb;
begin
  perform private.check_chat_signature('widget_source', p_id, p_timestamp, p_payload, p_signature, 60);
  v_request := p_payload::jsonb;
  v_workspace_id := private.open_widget(v_request ->> 'key', v_request ->> 'site');
  v_conversation_id := (v_request ->> 'conversation_id')::uuid;
  v_section_id := (v_request ->> 'section_id')::bigint;
  v_named := jsonb_build_array(jsonb_build_object('sectionId', v_section_id));

  if not (
    exists (
      select 1 from public.widget_starters as s
      where s.workspace_id = v_workspace_id and s.sources @> v_named
    )
    or (
      private.is_visitors_chat(v_workspace_id, v_conversation_id, v_request ->> 'secret_hash')
      and exists (
        select 1 from public.messages as m
        where m.conversation_id = v_conversation_id and m.sources @> v_named
      )
    )
  ) then
    raise exception 'This source is not part of your chat.' using errcode = 'P0001', hint = 'source_not_named';
  end if;

  -- No row when the document was changed or deleted since.
  return query
  select d.name, c.heading, c.content, c.page_start, c.page_end
  from public.document_chunks as c
  join public.documents as d on d.id = c.document_id
  where c.id = v_section_id and c.workspace_id = v_workspace_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Today's use, for the Widget page
-- ---------------------------------------------------------------------------

-- The counters are private. A member sees the numbers of their own workspace,
-- never who asked.
create function public.visitor_usage(p_workspace_id uuid, p_reserve numeric)
returns table (questions integer, neurons numeric, max_neurons numeric, has_room boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select
    u.questions, u.neurons, coalesce(s.workspace_neurons, s.neurons),
    private.widget_has_room(p_workspace_id, p_reserve)
  from private.chat_shares() as s
  cross join lateral (
    select count(*)::integer as questions, coalesce(sum(e.neurons), 0) as neurons
    from private.chat_events as e
    where e.workspace_id = p_workspace_id and e.share = s.share and e.day = (now() at time zone 'utc')::date
  ) as u
  where s.share = private.widget_share(p_workspace_id)
    and p_workspace_id in (select private.my_workspace_ids());
$$;

comment on function public.visitor_usage(uuid, numeric) is
  'What visitors asked and used today in one workspace, and whether they can still ask. Members only.';

-- ---------------------------------------------------------------------------
-- 10. Who may call what
-- ---------------------------------------------------------------------------

revoke all on function public.visitor_usage(uuid, numeric) from public, anon, service_role;
grant execute on function public.visitor_usage(uuid, numeric) to authenticated;

revoke all on function private.chat_shares() from public, anon, authenticated;
revoke all on function private.visitor_limits() from public, anon, authenticated;
revoke all on function private.are_site_addresses(text[]) from public, anon;
grant execute on function private.are_site_addresses(text[]) to authenticated;
revoke all on function private.reset_changed_starter() from public, anon, authenticated;
revoke all on function private.drop_saved_answers() from public, anon, authenticated;
revoke all on function private.share_has_room(text, uuid, date, numeric) from public, anon, authenticated;
revoke all on function private.open_question(
  uuid, uuid, uuid, text, numeric, text, text, integer, integer, numeric, integer
) from public, anon, authenticated;
revoke all on function private.raise_reservation(uuid, numeric, boolean) from public, anon, authenticated;
revoke all on function private.save_answer(uuid, jsonb, boolean) from public, anon, authenticated;
revoke all on function private.open_widget(text, text) from public, anon, authenticated;
revoke all on function private.is_visitors_chat(uuid, uuid, text) from public, anon, authenticated;
revoke all on function private.widget_share(uuid) from public, anon, authenticated;
revoke all on function private.widget_has_room(uuid, numeric) from public, anon, authenticated;

-- supabase/tests/database/010-guards.test.sql holds the same seven names. A
-- function that is added here and not there turns CI red.
revoke all on function public.widget_settings(uuid, bigint, text, text) from public, authenticated, service_role;
revoke all on function public.widget_begin(uuid, bigint, text, text) from public, authenticated, service_role;
revoke all on function public.widget_search(uuid, bigint, text, text) from public, authenticated, service_role;
revoke all on function public.widget_reserve(uuid, bigint, text, text) from public, authenticated, service_role;
revoke all on function public.widget_finish(uuid, bigint, text, text) from public, authenticated, service_role;
revoke all on function public.widget_chat(uuid, bigint, text, text) from public, authenticated, service_role;
revoke all on function public.widget_source(uuid, bigint, text, text) from public, authenticated, service_role;
grant execute on function public.widget_settings(uuid, bigint, text, text) to anon;
grant execute on function public.widget_begin(uuid, bigint, text, text) to anon;
grant execute on function public.widget_search(uuid, bigint, text, text) to anon;
grant execute on function public.widget_reserve(uuid, bigint, text, text) to anon;
grant execute on function public.widget_finish(uuid, bigint, text, text) to anon;
grant execute on function public.widget_chat(uuid, bigint, text, text) to anon;
grant execute on function public.widget_source(uuid, bigint, text, text) to anon;

comment on function public.widget_settings(uuid, bigint, text, text) is
  'How a widget looks and whether a website may use it. Only when our web server signed the request.';
comment on function public.widget_begin(uuid, bigint, text, text) is
  'Checks the widget and every visitor limit, reserves budget and saves the question. Only when our web server signed it.';
comment on function public.widget_search(uuid, bigint, text, text) is
  'Search for a visitor''s open question, in the workspace our web server signed.';
comment on function public.widget_reserve(uuid, bigint, text, text) is
  'Raises what a visitor''s question has reserved, before the backup model is called. Only when our web server signed it.';
comment on function public.widget_finish(uuid, bigint, text, text) is
  'Saves the answer to a visitor and its real usage, once. Only when our web server signed it.';
comment on function public.widget_chat(uuid, bigint, text, text) is
  'A visitor''s own chat, proven by its secret. Only when our web server signed the request.';
comment on function public.widget_source(uuid, bigint, text, text) is
  'The text of a source named in the visitor''s own chat. Only when our web server signed the request.';
