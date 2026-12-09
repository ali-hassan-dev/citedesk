-- Stage 1: profiles, workspaces, members and invites, plus the row-level
-- security (RLS) rules that keep every workspace's data private.
--
-- How to read this file:
--   1. Baseline privileges: who may touch new objects by default.
--   2. Helper functions in the "private" schema.
--   3. Tables, each followed by its grants and RLS policies.
--   4. Functions the app calls (create_workspace, accept_invite, ...).
--
-- Rules every table and function in this project follows:
--   * RLS is switched on for every table in the public schema.
--   * Every policy is written "to authenticated". Visitors who are not
--     logged in (the "anon" role) get no access through the database API.
--   * Policies call helpers as "(select private.my_workspace_ids())", so
--     Postgres runs the helper once per query instead of once per row.
--   * Security definer functions set "search_path = ''" and name every table
--     with its schema, so nobody can trick them into using a look-alike table.
--   * Execute rights go to "authenticated" only, never to "anon" or "public".
-- The pgTAP tests in supabase/tests/database check these rules automatically.

-- ---------------------------------------------------------------------------
-- 1. Baseline privileges
-- ---------------------------------------------------------------------------

-- Supabase grants new tables and functions to "anon" by default. Nothing in
-- this app is meant for anon through the database API, so we switch that
-- default off for objects created from now on. Each object below still gets
-- explicit grants, so the intent is visible next to it.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke execute on functions from public, anon;

create schema private;
comment on schema private is
  'Helper functions used inside RLS policies and triggers. Not exposed through the API.';

revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
alter default privileges in schema private revoke execute on functions from public, anon;

-- ---------------------------------------------------------------------------
-- 2. Types and shared helpers
-- ---------------------------------------------------------------------------

create type public.workspace_role as enum ('owner', 'admin', 'agent');
comment on type public.workspace_role is
  'owner: everything, including billing and deleting the workspace. '
  'admin: everything except billing and managing owners. '
  'agent: answers handoffs and reads the knowledge base.';

-- Keeps updated_at current on every UPDATE.
create function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.set_updated_at() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3a. profiles: one row per user, created automatically at sign up
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  display_name text not null check (char_length(display_name) between 1 and 80),
  avatar_url text check (avatar_url is null or avatar_url ~ '^https://'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.profiles is
  'Public details of each user. Visible to the user and to their teammates.';

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

-- Copies the email, name and avatar from auth.users into profiles when a user
-- signs up, and keeps email and avatar in sync afterwards.
create function private.sync_profile_from_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_avatar text := new.raw_user_meta_data ->> 'avatar_url';
begin
  if v_avatar is not null and (v_avatar !~ '^https://' or char_length(v_avatar) > 2048) then
    v_avatar := null;
  end if;

  insert into public.profiles (id, email, display_name, avatar_url)
  values (
    new.id,
    coalesce(new.email, ''),
    left(
      coalesce(
        nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
        nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
        nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
        'New user'
      ),
      80
    ),
    v_avatar
  )
  on conflict (id) do update
    set email = excluded.email,
        avatar_url = coalesce(excluded.avatar_url, public.profiles.avatar_url);

  return new;
end;
$$;

revoke all on function private.sync_profile_from_auth_user() from public, anon, authenticated;

create trigger on_auth_user_created_or_updated
  after insert or update of email, raw_user_meta_data on auth.users
  for each row execute function private.sync_profile_from_auth_user();

-- ---------------------------------------------------------------------------
-- 3b. workspaces: one row per business
-- ---------------------------------------------------------------------------

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 80),
  slug text not null unique
    check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 3 and 48),
  plan text not null default 'free' check (plan in ('free', 'pro')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.workspaces is
  'One row per business. The id is the workspace_id used by every other table.';
comment on column public.workspaces.plan is
  'Billing plan. Changed only by the server (Stripe webhooks), never by users.';

create index workspaces_created_by_idx on public.workspaces (created_by);

create trigger workspaces_set_updated_at
  before update on public.workspaces
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3c. workspace_members: who belongs to which workspace, and their role
-- ---------------------------------------------------------------------------

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.workspace_role not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

comment on table public.workspace_members is
  'Membership and role of each user in each workspace.';

-- The primary key already indexes (workspace_id, user_id). This second index
-- serves the most common lookup: "which workspaces does this user belong to?"
create index workspace_members_user_id_workspace_id_idx
  on public.workspace_members (user_id, workspace_id);

-- The heart of the isolation model. Returns the ids of the workspaces the
-- logged-in user belongs to, optionally only those where they hold one of the
-- given roles. It is "security definer" so it can read workspace_members
-- without triggering that table's own policies (which call this function).
create function private.my_workspace_ids(p_roles public.workspace_role[] default null)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.workspace_id
  from public.workspace_members as m
  where m.user_id = (select auth.uid())
    and (p_roles is null or m.role = any (p_roles));
$$;

comment on function private.my_workspace_ids(public.workspace_role[]) is
  'Workspaces the current user belongs to, optionally filtered by role. Used by RLS policies.';

revoke all on function private.my_workspace_ids(public.workspace_role[]) from public, anon;
grant execute on function private.my_workspace_ids(public.workspace_role[]) to authenticated;

-- A workspace must always keep at least one owner. This trigger blocks
-- demoting or removing the last one, but still lets a deleted workspace take
-- its members with it.
create function private.protect_last_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role <> 'owner' or (tg_op = 'UPDATE' and new.role = 'owner') then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  -- Lock the workspace row so two owners can't demote each other at the
  -- same moment and leave nobody in charge.
  perform 1 from public.workspaces as w where w.id = old.workspace_id for update;
  if not found then
    -- The workspace itself is being deleted.
    return old;
  end if;

  if not exists (
    select 1
    from public.workspace_members as m
    where m.workspace_id = old.workspace_id
      and m.role = 'owner'
      and m.user_id <> old.user_id
  ) then
    raise exception 'A workspace must keep at least one owner.'
      using errcode = 'P0001', hint = 'last_owner';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function private.protect_last_owner() from public, anon, authenticated;

create trigger workspace_members_protect_last_owner
  before update of role or delete on public.workspace_members
  for each row execute function private.protect_last_owner();

-- ---------------------------------------------------------------------------
-- 3d. workspace_invites: pending invites only (a row is deleted once used)
-- ---------------------------------------------------------------------------

create table public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text not null check (
    email = lower(email)
    and char_length(email) <= 254
    and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  ),
  role public.workspace_role not null check (role in ('admin', 'agent')),
  -- SHA-256 of the secret in the invite link. The secret itself is never
  -- stored, so a copy of the database can't be used to accept invites.
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by uuid references public.profiles (id) on delete set null,
  expires_at timestamptz not null default (now() + interval '7 days'),
  created_at timestamptz not null default now(),
  -- One pending invite per email per workspace. Its index starts with
  -- workspace_id, so it also serves lookups by workspace.
  unique (workspace_id, email)
);

comment on table public.workspace_invites is
  'Pending invites. Accepting an invite deletes its row, so each link works once.';

create index workspace_invites_invited_by_idx on public.workspace_invites (invited_by);

-- ---------------------------------------------------------------------------
-- 3e. Grants: exactly what logged-in users may do through the API
-- ---------------------------------------------------------------------------
-- Supabase starts by granting everything. We take it all back and grant only
-- what the app needs. Column lists limit what an UPDATE may change: for
-- example, nobody can change a workspace's plan or their own email.

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;

revoke all on public.workspaces from anon, authenticated;
grant select, delete on public.workspaces to authenticated;
grant update (name) on public.workspaces to authenticated;
-- No insert grant: new workspaces go through create_workspace().

revoke all on public.workspace_members from anon, authenticated;
grant select, delete on public.workspace_members to authenticated;
grant update (role) on public.workspace_members to authenticated;
-- No insert grant: members join through create_workspace() or accept_invite().

revoke all on public.workspace_invites from anon, authenticated;
grant select, insert, delete on public.workspace_invites to authenticated;

-- ---------------------------------------------------------------------------
-- 3f. Row-level security policies
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_invites enable row level security;

-- profiles
create policy "profiles: read yourself and your teammates"
  on public.profiles for select to authenticated
  using (
    id = (select auth.uid())
    or id in (
      select m.user_id
      from public.workspace_members as m
      where m.workspace_id in (select private.my_workspace_ids())
    )
  );

create policy "profiles: update yourself"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- workspaces
create policy "workspaces: members can read"
  on public.workspaces for select to authenticated
  using (id in (select private.my_workspace_ids()));

create policy "workspaces: owners and admins can rename"
  on public.workspaces for update to authenticated
  using (id in (select private.my_workspace_ids('{owner,admin}')))
  with check (id in (select private.my_workspace_ids('{owner,admin}')));

create policy "workspaces: owners can delete"
  on public.workspaces for delete to authenticated
  using (id in (select private.my_workspace_ids('{owner}')));

-- workspace_members
create policy "members: members can read their workspace's members"
  on public.workspace_members for select to authenticated
  using (workspace_id in (select private.my_workspace_ids()));

-- "using" checks the row before the change, "with check" checks it after.
-- Together: owners can change anyone's role; admins can change non-owners,
-- and can't turn anyone into an owner.
create policy "members: owners change any role, admins change non-owners"
  on public.workspace_members for update to authenticated
  using (
    workspace_id in (select private.my_workspace_ids('{owner}'))
    or (role <> 'owner' and workspace_id in (select private.my_workspace_ids('{admin}')))
  )
  with check (
    workspace_id in (select private.my_workspace_ids('{owner}'))
    or (role <> 'owner' and workspace_id in (select private.my_workspace_ids('{admin}')))
  );

create policy "members: owners remove anyone, admins remove non-owners, anyone can leave"
  on public.workspace_members for delete to authenticated
  using (
    user_id = (select auth.uid())
    or workspace_id in (select private.my_workspace_ids('{owner}'))
    or (role <> 'owner' and workspace_id in (select private.my_workspace_ids('{admin}')))
  );

-- workspace_invites
create policy "invites: owners and admins can read"
  on public.workspace_invites for select to authenticated
  using (workspace_id in (select private.my_workspace_ids('{owner,admin}')));

create policy "invites: owners and admins can create"
  on public.workspace_invites for insert to authenticated
  with check (
    workspace_id in (select private.my_workspace_ids('{owner,admin}'))
    and invited_by = (select auth.uid())
  );

create policy "invites: owners and admins can revoke"
  on public.workspace_invites for delete to authenticated
  using (workspace_id in (select private.my_workspace_ids('{owner,admin}')));

-- ---------------------------------------------------------------------------
-- 4. Functions the app calls
-- ---------------------------------------------------------------------------

-- Turns "Northwind Outdoor!" into "northwind-outdoor".
create function private.slugify(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select trim(both '-' from left(regexp_replace(lower(p_text), '[^a-z0-9]+', '-', 'g'), 40));
$$;

revoke all on function private.slugify(text) from public, anon, authenticated;

-- Creates a workspace and makes the caller its owner, in one transaction.
-- This has to be a security definer function: the RLS rules only let members
-- add members, and a brand-new workspace has no members yet.
create function public.create_workspace(p_name text)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_name text := trim(p_name);
  v_base text;
  v_slug text;
  v_workspace public.workspaces;
begin
  if v_user_id is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  if v_name is null or char_length(v_name) not between 1 and 80 then
    raise exception 'Workspace name must be 1 to 80 characters.' using errcode = '22023';
  end if;

  v_base := private.slugify(v_name);
  if char_length(v_base) < 3 then
    v_base := 'workspace';
  end if;

  v_slug := v_base;
  while exists (select 1 from public.workspaces as w where w.slug = v_slug) loop
    v_slug := v_base || '-' || substr(md5(gen_random_uuid()::text), 1, 6);
  end loop;

  insert into public.workspaces (name, slug, created_by)
  values (v_name, v_slug, v_user_id)
  returning * into v_workspace;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_workspace.id, v_user_id, 'owner');

  return v_workspace;
end;
$$;

revoke all on function public.create_workspace(text) from public, anon, service_role;
grant execute on function public.create_workspace(text) to authenticated;

-- Shows "You're invited to X as Y" before the user accepts. Only works for
-- someone who holds the secret link and is logged in.
create function public.get_invite_preview(p_token text)
returns table (workspace_name text, role public.workspace_role, email text, expired boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select w.name, i.role, i.email, i.expires_at <= now()
  from public.workspace_invites as i
  join public.workspaces as w on w.id = i.workspace_id
  where i.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
    and (select auth.uid()) is not null;
$$;

revoke all on function public.get_invite_preview(text) from public, anon, service_role;
grant execute on function public.get_invite_preview(text) to authenticated;

-- Accepts an invite: checks the secret, the expiry date, and that the
-- logged-in user's confirmed email matches the invited email. Adds the
-- member, deletes the invite (so the link works once) and returns the
-- workspace slug for the redirect.
create function public.accept_invite(p_token text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email text;
  v_invite public.workspace_invites;
  v_slug text;
begin
  if v_user_id is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  select lower(u.email) into v_email
  from auth.users as u
  where u.id = v_user_id
    and u.email_confirmed_at is not null;

  select * into v_invite
  from public.workspace_invites as i
  where i.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
  for update;

  if not found then
    raise exception 'This invite link is not valid or has already been used.'
      using errcode = 'P0001', hint = 'invite_not_found';
  end if;

  if v_invite.expires_at <= now() then
    raise exception 'This invite has expired. Ask for a new one.'
      using errcode = 'P0001', hint = 'invite_expired';
  end if;

  if v_email is null or v_email <> v_invite.email then
    raise exception 'This invite was sent to a different email address.'
      using errcode = 'P0001', hint = 'invite_email_mismatch';
  end if;

  -- Someone who is already a member keeps their current role.
  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_invite.workspace_id, v_user_id, v_invite.role)
  on conflict (workspace_id, user_id) do nothing;

  delete from public.workspace_invites as i where i.id = v_invite.id;

  select w.slug into v_slug from public.workspaces as w where w.id = v_invite.workspace_id;
  return v_slug;
end;
$$;

revoke all on function public.accept_invite(text) from public, anon, service_role;
grant execute on function public.accept_invite(text) to authenticated;
