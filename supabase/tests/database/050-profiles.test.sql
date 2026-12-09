-- profiles: created at sign up, visible to yourself and your teammates only,
-- and the only thing you can change is your own display name.

begin;
select plan(9);
select tests.seed_two_workspaces();

select is(
  (select display_name from public.profiles where id = tests.id('ava')),
  'Ava Reed',
  'signing up creates a profile with the user''s name'
);

insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, raw_user_meta_data)
values (
  gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'sly@example.test', now(), '{"name": "Sly", "avatar_url": "javascript:alert(1)"}'
);

select is(
  (select avatar_url from public.profiles where email = 'sly@example.test'),
  null,
  'an avatar URL that is not https is dropped'
);

-- Ava ----------------------------------------------------------------------
select tests.authenticate_as(tests.id('ava'));

select results_eq(
  $$ select id from public.profiles order by id $$,
  array[tests.id('ava'), tests.id('cal'), tests.id('dee')],
  'Ava sees herself and her teammates, and not Ben from workspace B'
);

select is(
  tests.rows_changed($$ update public.profiles set display_name = 'X' where id = tests.id('ben') $$),
  0::bigint,
  'Ava cannot rename someone from another workspace'
);

select is(
  tests.rows_changed($$ update public.profiles set display_name = 'X' where id = tests.id('cal') $$),
  0::bigint,
  'Ava cannot rename a teammate either'
);

select is(
  tests.rows_changed($$ update public.profiles set display_name = 'Ava R.' where id = tests.id('ava') $$),
  1::bigint,
  'Ava can change her own display name'
);

select throws_ok(
  $$ update public.profiles set email = 'other@example.test' where id = tests.id('ava') $$,
  '42501',
  null,
  'nobody can change the email on their profile directly'
);

-- Visitors who are not logged in -------------------------------------------
select tests.authenticate_as_anon();

select throws_ok(
  $$ select * from public.profiles $$,
  '42501',
  null,
  'anon cannot read profiles'
);

-- Email changes in auth flow through to the profile ------------------------
select tests.clear_authentication();
update auth.users set email = 'ava.reed@example.test' where id = tests.id('ava');

select is(
  (select email from public.profiles where id = tests.id('ava')),
  'ava.reed@example.test',
  'a changed login email is copied to the profile'
);

select * from finish();
rollback;
