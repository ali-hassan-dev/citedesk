# 0001: Keep tenants apart with row-level security

- Status: accepted
- Decided in: Stage 1 (December 2026). This record was written in Stage 2 to
  document that decision; nothing about it changed.

## Context

CiteDesk is multi-tenant: many businesses (workspaces) share one app and one
database. A support agent holds private material, such as help docs, customer
conversations and order details. One business seeing another's data would end
the product, so isolation can't depend on every query being written
correctly.

## Decision

All workspaces share the same tables. Every table that holds workspace data
has a `workspace_id` column, and Postgres row-level security (RLS) decides
which rows each signed-in user can see or change:

- Every table in `public` has RLS turned on.
- Policies apply `to authenticated` and check membership through one helper,
  called as a sub-select: `workspace_id in (select private.my_workspace_ids())`.
- Functions that need extra rights (`security definer`) use an empty
  `search_path`, name every object with its schema, and only signed-in users
  may call them.
- The web app checks membership and role before every write as well
  (`requireMembership`). RLS is never the only check, and the app's check is
  never the only check either.
- pgTAP guard tests fail the build if a new table forgets RLS, a policy is
  written for the wrong role, or a `workspace_id` column has no index.

## Options considered

| Option | Why not |
| --- | --- |
| A separate database per business | Strongest isolation, but each one costs money and needs its own migrations. Not possible on free plans. |
| A separate Postgres schema per business | Every migration has to run once per business, and connection pooling gets harder. A lot of moving parts for a small team. |
| Filter by `workspace_id` in app code only | One forgotten `where` clause leaks data, and nothing in the database would stop it. |
| **Shared tables with RLS (chosen)** | The database itself refuses rows from other workspaces, whatever the app code does. |

## Consequences

- A bug in a server action can't return another workspace's rows: the
  database filters them out before they leave Postgres.
- Every new table needs a `workspace_id`, an index that starts with it, and
  policies. The guard tests make forgetting any of these fail CI.
- Policies call the helper through a sub-select, so Postgres runs it once per
  query instead of once per row.
- Stage 2 extended the same rule to files and live updates: uploads are
  allowed only to a pending document's path in your own workspace, and the
  private Realtime topic for a workspace is readable only by its members.
