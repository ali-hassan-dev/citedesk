-- workspace_members: isolation between workspaces, and the role rules inside
-- one workspace (owners, admins, agents, and the last-owner guard).

begin;
select plan(17);
select tests.seed_two_workspaces();

-- Isolation: Ava (owner of A) against workspace B ---------------------------
select tests.authenticate_as(tests.id('ava'));

select results_eq(
  $$ select user_id from public.workspace_members order by user_id $$,
  array[tests.id('ava'), tests.id('cal'), tests.id('dee')],
  'Ava sees only the members of workspace A'
);

select throws_ok(
  $$ insert into public.workspace_members (workspace_id, user_id, role)
     values (tests.id('workspace_b'), tests.id('ava'), 'owner') $$,
  '42501',
  null,
  'Ava cannot add herself to workspace B'
);

select is(
  tests.rows_changed($$ update public.workspace_members set role = 'agent' where workspace_id = tests.id('workspace_b') $$),
  0::bigint,
  'Ava cannot change roles in workspace B'
);

select is(
  tests.rows_changed($$ delete from public.workspace_members where workspace_id = tests.id('workspace_b') $$),
  0::bigint,
  'Ava cannot remove members of workspace B'
);

select tests.clear_authentication();

select results_eq(
  $$ select user_id, role::text from public.workspace_members where workspace_id = tests.id('workspace_b') $$,
  $$ values (tests.id('ben'), 'owner') $$,
  'workspace B still has Ben as its only owner'
);

-- Dee, agent ---------------------------------------------------------------
select tests.authenticate_as(tests.id('dee'));

select is(
  tests.rows_changed($$ update public.workspace_members set role = 'admin' where user_id = tests.id('dee') $$),
  0::bigint,
  'an agent cannot promote themselves'
);

select is(
  tests.rows_changed($$ delete from public.workspace_members where user_id = tests.id('cal') $$),
  0::bigint,
  'an agent cannot remove other members'
);

-- Cal, admin ---------------------------------------------------------------
select tests.authenticate_as(tests.id('cal'));

select throws_ok(
  $$ update public.workspace_members set role = 'owner'
     where workspace_id = tests.id('workspace_a') and user_id = tests.id('dee') $$,
  '42501',
  null,
  'an admin cannot make anyone an owner'
);

select is(
  tests.rows_changed($$ update public.workspace_members set role = 'agent' where user_id = tests.id('ava') $$),
  0::bigint,
  'an admin cannot demote an owner'
);

select is(
  tests.rows_changed($$ delete from public.workspace_members where user_id = tests.id('ava') $$),
  0::bigint,
  'an admin cannot remove an owner'
);

select is(
  tests.rows_changed($$ update public.workspace_members set role = 'admin' where user_id = tests.id('dee') $$),
  1::bigint,
  'an admin can promote an agent to admin'
);

select is(
  tests.rows_changed($$ update public.workspace_members set role = 'agent' where user_id = tests.id('dee') $$),
  1::bigint,
  'an admin can demote an admin to agent'
);

-- Ava, owner ---------------------------------------------------------------
select tests.authenticate_as(tests.id('ava'));

select throws_ok(
  $$ update public.workspace_members set role = 'admin'
     where workspace_id = tests.id('workspace_a') and user_id = tests.id('ava') $$,
  'P0001',
  'A workspace must keep at least one owner.',
  'the last owner cannot demote themselves'
);

select throws_ok(
  $$ delete from public.workspace_members
     where workspace_id = tests.id('workspace_a') and user_id = tests.id('ava') $$,
  'P0001',
  'A workspace must keep at least one owner.',
  'the last owner cannot leave'
);

select is(
  tests.rows_changed($$ update public.workspace_members set role = 'owner' where user_id = tests.id('cal') $$),
  1::bigint,
  'an owner can make an admin an owner'
);

select is(
  tests.rows_changed($$ delete from public.workspace_members
                        where workspace_id = tests.id('workspace_a') and user_id = tests.id('ava') $$),
  1::bigint,
  'once there is a second owner, the first one can leave'
);

-- Anyone can leave ---------------------------------------------------------
select tests.authenticate_as(tests.id('dee'));

select is(
  tests.rows_changed($$ delete from public.workspace_members where user_id = tests.id('dee') $$),
  1::bigint,
  'an agent can leave the workspace'
);

select * from finish();
rollback;
