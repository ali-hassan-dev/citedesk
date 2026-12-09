-- Guard tests: they check the security rules themselves, across the whole
-- schema, instead of one table at a time. When a later stage adds a table or
-- function that breaks a rule, one of these fails and CI turns red.

begin;
select plan(7);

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

select is_empty(
  $$
    select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
    from pg_proc as p
    join pg_namespace as n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and has_function_privilege('anon', p.oid, 'execute')
      and not exists (select 1 from pg_depend as d where d.objid = p.oid and d.deptype = 'e')
  $$,
  'visitors who are not logged in (anon) cannot call any of our functions'
);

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
