-- Row counts for the restore check in .github/workflows/backup.yml.
-- One line per table: "schema.table count", for the schemas the backup
-- holds (auth, public, private). Run against the live database before the
-- dump and against the restored copy after it; the lists must match.
select format('%I.%I', n.nspname, c.relname) || ' ' ||
  (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
from pg_catalog.pg_class as c
join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
where c.relkind in ('r', 'p')
  and not c.relispartition
  and (n.nspname in ('public', 'private') or (n.nspname, c.relname) in (('auth', 'users'), ('auth', 'identities')))
order by 1;
