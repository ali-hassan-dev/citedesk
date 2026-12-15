-- Stage 2: how much of its document allowance a workspace has used, for the
-- Documents page. The limits come from private.plan_limits(), the same
-- function start_document_upload() enforces, so the page and the database
-- can never disagree.

create function public.document_usage(p_workspace_id uuid)
returns table (
  document_count integer,
  total_bytes bigint,
  max_documents integer,
  max_total_bytes bigint,
  max_uploads_per_hour integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    count(d.id)::integer,
    coalesce(sum(d.size_bytes), 0)::bigint,
    l.max_documents,
    l.max_total_bytes,
    l.max_uploads_per_hour
  from public.workspaces as w
  cross join lateral private.plan_limits(w.plan) as l
  left join public.documents as d on d.workspace_id = w.id
  where w.id = p_workspace_id
    and w.id in (select private.my_workspace_ids())
  group by l.max_documents, l.max_total_bytes, l.max_uploads_per_hour;
$$;

comment on function public.document_usage(uuid) is
  'Documents used and allowed in a workspace. Members only; returns no row for anyone else.';

revoke all on function public.document_usage(uuid) from public, anon, service_role;
grant execute on function public.document_usage(uuid) to authenticated;
