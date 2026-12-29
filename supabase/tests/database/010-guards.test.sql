-- Guard tests: they check the security rules themselves, across the whole
-- schema, instead of one table at a time. When a later stage adds a table or
-- function that breaks a rule, one of these fails and CI turns red.

begin;
select plan(23);

select is_empty(
  $$
    select c.relname
    from pg_class as c
    join pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind in ('r', 'p')
      and not c.relrowsecurity
  $$,
  'every table in the public schema has row-level security switched on'
);

select is_empty(
  $$
    select c.relname
    from pg_attribute as a
    join pg_class as c on c.oid = a.attrelid
    join pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind in ('r', 'p')
      and a.attname = 'workspace_id'
      and not a.attisdropped
      and not exists (
        select 1 from pg_index as i
        where i.indrelid = c.oid and i.indkey[0] = a.attnum
      )
  $$,
  'every workspace_id column has an index that starts with it'
);

select is_empty(
  $$
    select tablename || ': ' || policyname
    from pg_policies
    where schemaname = 'public'
      and roles <> '{authenticated}'::name[]
  $$,
  'every policy applies to logged-in users only ("to authenticated")'
);

select is_empty(
  $$
    select tablename || ': ' || policyname
    from pg_policies
    where schemaname = 'public'
      -- Postgres stores "(select f())" as "( SELECT f() AS f)". Remove every
      -- call that sits right after SELECT; any call left over is a bare one.
      and (
        replace(coalesce(qual, '') || coalesce(with_check, ''), 'SELECT private.my_workspace_ids(', '')
          like '%private.my_workspace_ids(%'
        or replace(coalesce(qual, '') || coalesce(with_check, ''), 'SELECT auth.uid()', '')
          like '%auth.uid()%'
      )
  $$,
  'policies call my_workspace_ids() and auth.uid() through a sub-select, so they run once per query'
);

select is_empty(
  $$
    select n.nspname || '.' || p.proname
    from pg_proc as p
    join pg_namespace as n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and p.prosecdef
      and not coalesce(p.proconfig @> array['search_path=""'], false)
      and not exists (select 1 from pg_depend as d where d.objid = p.oid and d.deptype = 'e')
  $$,
  'every security definer function sets search_path to an empty string'
);

-- The only functions a visitor's request may reach. A name goes on this list by
-- hand, after somebody checked that the function starts with
-- private.check_chat_signature. A pattern such as "widget_*" would let a new
-- function in without anybody looking at it.
create temporary table open_to_visitors (name text primary key) on commit drop;
grant select on open_to_visitors to anon;
insert into open_to_visitors values
  ('widget_begin'), ('widget_chat'), ('widget_finish'), ('widget_reserve'),
  ('widget_search'), ('widget_settings'), ('widget_source');

select results_eq(
  $$
    select (n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')') collate "C"
    from pg_proc as p
    join pg_namespace as n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and has_function_privilege('anon', p.oid, 'execute')
      and not exists (select 1 from pg_depend as d where d.objid = p.oid and d.deptype = 'e')
    order by 1
  $$,
  $$
    select ('public.' || o.name || '(p_id uuid, p_timestamp bigint, p_payload text, p_signature text)') collate "C"
    from open_to_visitors as o order by 1
  $$,
  'visitors who are not logged in (anon) can call the seven functions on the list, and no others'
);

select is_empty(
  $$
    select p.proname
    from pg_proc as p
    join open_to_visitors as o on o.name = p.proname
    where p.pronamespace = 'public'::regnamespace
      and (
        has_function_privilege('authenticated', p.oid, 'execute')
        or has_function_privilege('service_role', p.oid, 'execute')
      )
  $$,
  'and nobody else can call those seven'
);

-- Calls each one the way a stranger could, straight at the database.
delete from vault.secrets where name = 'chat_signing_secret';
select vault.create_secret('whsec_Y2l0ZWRlc2sgcGd0YXAgY2hhdCB0ZXN0Li4uLi4uLi4=', 'chat_signing_secret');
create function pg_temp.call(p_name text, p_signature text) returns text language sql as $$
  select format(
    'select * from public.%I(gen_random_uuid(), extract(epoch from now())::bigint, ''{}'', %L)', p_name, p_signature
  );
$$;
select tests.authenticate_as_anon();
select throws_ok(
  pg_temp.call(o.name, 'v1,bWFkZSB1cA=='), '42501', 'Only the web server can do this.',
  o.name || ' refuses a made-up signature'
) from open_to_visitors as o order by o.name;
select throws_ok(
  pg_temp.call(o.name, null), '42501', 'Only the web server can do this.', o.name || ' refuses a missing signature'
) from open_to_visitors as o order by o.name;
select throws_ok(
  format('select * from public.search_chunks(%L, null, ''refund'')', tests.id('workspace_a')),
  '42501', null, 'search_chunks, which has no membership check for visitors, stays closed to them'
);
select tests.clear_authentication();

select is_empty(
  $$
    select c.relname
    from pg_class as c
    join pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind in ('r', 'p', 'v', 'm')
      and (
        has_table_privilege('anon', c.oid, 'select')
        or has_table_privilege('anon', c.oid, 'insert')
        or has_table_privilege('anon', c.oid, 'update')
        or has_table_privilege('anon', c.oid, 'delete')
      )
  $$,
  'visitors who are not logged in (anon) have no access to any table'
);

select * from finish();
rollback;
