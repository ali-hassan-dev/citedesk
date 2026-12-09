-- workspace_invites: isolation between workspaces, who may invite, and the
-- accept flow (right email, expiry, one use only).

begin;
select plan(18);
select tests.seed_two_workspaces();
select tests.create_user('new@example.test', 'Nia Hart', tests.id('nia'));
select tests.create_user('wrong@example.test', 'Wes Lund', tests.id('wes'));

-- Isolation: Ava (owner of A) against workspace B ---------------------------
select tests.authenticate_as(tests.id('ava'));

select results_eq(
  $$ select email from public.workspace_invites $$,
  array['new@example.test'],
  'Ava sees only the invites of workspace A'
);

select throws_ok(
  $$ insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by)
     values (tests.id('workspace_b'), 'spy@example.test', 'agent', repeat('a', 64), tests.id('ava')) $$,
  '42501',
  null,
  'Ava cannot create invites for workspace B'
);

select is(
  tests.rows_changed($$ delete from public.workspace_invites where workspace_id = tests.id('workspace_b') $$),
  0::bigint,
  'Ava cannot revoke invites of workspace B'
);

-- Who may invite -----------------------------------------------------------
select lives_ok(
  $$ insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by)
     values (tests.id('workspace_a'), 'helper@example.test', 'agent', repeat('b', 64), tests.id('ava')) $$,
  'an owner can invite people'
);

select throws_ok(
  $$ insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by)
     values (tests.id('workspace_a'), 'boss@example.test', 'owner', repeat('c', 64), tests.id('ava')) $$,
  '23514',
  null,
  'an invite can never make someone an owner'
);

select throws_ok(
  $$ insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by)
     values (tests.id('workspace_a'), 'ghost@example.test', 'agent', repeat('d', 64), tests.id('cal')) $$,
  '42501',
  null,
  'invited_by must be the person sending the invite'
);

select tests.authenticate_as(tests.id('dee'));

select is_empty(
  $$ select * from public.workspace_invites $$,
  'an agent cannot see invites'
);

select throws_ok(
  $$ insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by)
     values (tests.id('workspace_a'), 'pal@example.test', 'agent', repeat('e', 64), tests.id('dee')) $$,
  '42501',
  null,
  'an agent cannot invite people'
);

select tests.authenticate_as(tests.id('cal'));

select lives_ok(
  $$ insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by)
     values (tests.id('workspace_a'), 'lead@example.test', 'admin', repeat('f', 64), tests.id('cal')) $$,
  'an admin can invite people'
);

-- Accepting ----------------------------------------------------------------
select tests.authenticate_as(tests.id('wes'));

select throws_ok(
  $$ select public.accept_invite('token-for-a') $$,
  'P0001',
  'This invite was sent to a different email address.',
  'someone with a different email cannot use the link'
);

select tests.authenticate_as(tests.id('nia'));

select results_eq(
  $$ select workspace_name, role::text, expired from public.get_invite_preview('token-for-a') $$,
  $$ values ('Alpine Supply', 'agent', false) $$,
  'the invited person sees the workspace name and role before accepting'
);

select is_empty(
  $$ select * from public.get_invite_preview('a-made-up-token') $$,
  'a made-up token reveals nothing'
);

select is(
  public.accept_invite('token-for-a'),
  'alpine-supply',
  'the invited person can accept, and gets the workspace slug back'
);

select results_eq(
  $$ select workspace_id, role::text from public.workspace_members where user_id = tests.id('nia') $$,
  $$ values (tests.id('workspace_a'), 'agent') $$,
  'they join workspace A only, with the invited role'
);

select throws_ok(
  $$ select public.accept_invite('token-for-a') $$,
  'P0001',
  'This invite link is not valid or has already been used.',
  'an invite link works only once'
);

select tests.clear_authentication();
insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at)
values (tests.id('workspace_b'), 'new@example.test', 'agent', tests.token_hash('old-token'), tests.id('ben'), now() - interval '1 day');
select tests.authenticate_as(tests.id('nia'));

select throws_ok(
  $$ select public.accept_invite('old-token') $$,
  'P0001',
  'This invite has expired. Ask for a new one.',
  'an expired invite cannot be accepted'
);

-- Visitors who are not logged in -------------------------------------------
select tests.authenticate_as_anon();

select throws_ok(
  $$ select public.accept_invite('token-for-b') $$,
  '42501',
  null,
  'anon cannot accept invites'
);

select throws_ok(
  $$ select * from public.get_invite_preview('token-for-b') $$,
  '42501',
  null,
  'anon cannot preview invites'
);

select * from finish();
rollback;
