-- Local development data, loaded by `just seed` (supabase db reset).
--
-- Two users, each owning one workspace, so you can see isolation for
-- yourself: sign in as Ava and try to open Ben's workspace.
--
--   ava@citedesk.test  owner of "Northwind Outdoor"
--   ben@citedesk.test  owner of "Harbor Books"
--
-- Sign in at http://localhost:3000/login with either email. The magic link
-- arrives in Mailpit, the local test inbox: http://127.0.0.1:54324
--
-- All names and companies here are fictional.

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new,
  email_change_token_current, phone_change, phone_change_token, reauthentication_token
) values
  (
    '00000000-0000-0000-0000-000000000000', '10000000-0000-4000-8000-000000000001',
    'authenticated', 'authenticated', 'ava@citedesk.test', '', now(),
    '{"provider": "email", "providers": ["email"]}', '{"full_name": "Ava Reed"}', now(), now(),
    '', '', '', '', '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000', '10000000-0000-4000-8000-000000000002',
    'authenticated', 'authenticated', 'ben@citedesk.test', '', now(),
    '{"provider": "email", "providers": ["email"]}', '{"full_name": "Ben Cole"}', now(), now(),
    '', '', '', '', '', '', '', ''
  );

-- Supabase Auth needs an identity row to let these users sign in by email.
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values
  (
    gen_random_uuid(), '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'email',
    '{"sub": "10000000-0000-4000-8000-000000000001", "email": "ava@citedesk.test", "email_verified": true}',
    now(), now(), now()
  ),
  (
    gen_random_uuid(), '10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'email',
    '{"sub": "10000000-0000-4000-8000-000000000002", "email": "ben@citedesk.test", "email_verified": true}',
    now(), now(), now()
  );

insert into public.workspaces (id, name, slug, created_by) values
  ('20000000-0000-4000-8000-000000000001', 'Northwind Outdoor', 'northwind-outdoor', '10000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000002', 'Harbor Books', 'harbor-books', '10000000-0000-4000-8000-000000000002');

insert into public.workspace_members (workspace_id, user_id, role) values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'owner'),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'owner');
