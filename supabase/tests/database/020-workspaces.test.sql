-- workspaces: a member of workspace A can't read, change or delete
-- workspace B, and nobody can create workspaces or change plans directly.

begin;
select plan(16);
select tests.seed_two_workspaces();

-- Ava, owner of workspace A ------------------------------------------------
select tests.authenticate_as(tests.id('ava'));

select results_eq(
  $$ select id from public.workspaces $$,
  array[tests.id('workspace_a')],
  'Ava sees only her own workspace'
);

select is(
  tests.rows_changed($$ update public.workspaces set name = 'Hacked' where id = tests.id('workspace_b') $$),
  0::bigint,
  'Ava cannot rename workspace B'
);

select is(
  tests.rows_changed($$ delete from public.workspaces where id = tests.id('workspace_b') $$),
  0::bigint,
  'Ava cannot delete workspace B'
);

select throws_ok(
  $$ insert into public.workspaces (name, slug) values ('Sneaky', 'sneaky') $$,
  '42501',
  null,
  'nobody can insert workspaces directly (create_workspace() is the only way)'
);

select throws_ok(
  $$ update public.workspaces set plan = 'pro' where id = tests.id('workspace_a') $$,
  '42501',
  null,
  'an owner cannot change their own plan (only the billing webhook can)'
);

select is(
  tests.rows_changed($$ update public.workspaces set name = 'Alpine Supply Co' where id = tests.id('workspace_a') $$),
  1::bigint,
  'Ava can rename her own workspace'
);

-- Dee, agent in workspace A ----------------------------------------------
select tests.authenticate_as(tests.id('dee'));

select is(
  tests.rows_changed($$ update public.workspaces set name = 'Agent Was Here' where id = tests.id('workspace_a') $$),
  0::bigint,
  'an agent cannot rename the workspace'
);

select is(
  tests.rows_changed($$ delete from public.workspaces where id = tests.id('workspace_a') $$),
  0::bigint,
  'an agent cannot delete the workspace'
);

-- Visitors who are not logged in -------------------------------------------
select tests.authenticate_as_anon();

select throws_ok(
  $$ select * from public.workspaces $$,
  '42501',
  null,
  'anon cannot read workspaces at all'
);

select throws_ok(
  $$ select public.create_workspace('Anon Shop') $$,
  '42501',
  null,
  'anon cannot call create_workspace()'
);

-- Check what really happened, as the database owner ------------------------
select tests.clear_authentication();

select is(
  (select name from public.workspaces where id = tests.id('workspace_b')),
  'Bayside Books',
  'workspace B is unchanged after all those attempts'
);

-- create_workspace() as Ben -------------------------------------------------
select tests.authenticate_as(tests.id('ben'));

select isnt(
  (select slug from public.create_workspace('Bayside Books')),
  'bayside-books',
  'a name that is already taken gets a slug with a random suffix'
);

select is(
  (
    select m.role
    from public.workspace_members as m
    join public.workspaces as w on w.id = m.workspace_id
    where w.slug like 'bayside-books-%' and m.user_id = tests.id('ben')
  ),
  'owner'::public.workspace_role,
  'the creator of a workspace becomes its owner'
);

select throws_ok(
  $$ select public.create_workspace('   ') $$,
  '22023',
  'Workspace name must be 1 to 80 characters.',
  'a blank workspace name is rejected'
);

-- Deleting a workspace takes its members and invites with it ----------------
select tests.authenticate_as(tests.id('ava'));

select is(
  tests.rows_changed($$ delete from public.workspaces where id = tests.id('workspace_a') $$),
  1::bigint,
  'an owner can delete their workspace'
);

select tests.clear_authentication();

select is(
  (select count(*) from public.workspace_members where workspace_id = tests.id('workspace_a')),
  0::bigint,
  'the deleted workspace''s memberships are gone too'
);

select * from finish();
rollback;
