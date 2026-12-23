-- The indexing budget counts the last 30 days instead of the calendar month.
--
-- Why: Vercel Hobby has no monthly reset. Each day's CPU time stops counting
-- 30 days later. With a budget per calendar month, 2 hours at the end of one
-- month and 2 more at the start of the next would use all 4 hours Vercel
-- includes, and a paused Hobby account stays paused until support helps.
--
-- Works with the code that is live before this change: it calls
-- ingest_record_cpu with the same arguments.

-- CPU time spent indexing, per day (UTC). One small row a day, kept as history.
create table private.indexing_cpu_days (
  day date primary key,
  cpu_ms bigint not null default 0 check (cpu_ms >= 0)
);

alter table private.indexing_cpu_days enable row level security;
grant select, insert, update on private.indexing_cpu_days to service_role;

-- Keep what was already counted. We don't know which days it was spent on, so
-- it goes on the latest day it could have been, and never stops counting early.
insert into private.indexing_cpu_days (day, cpu_ms)
select least((m.month + interval '1 month - 1 day')::date, (now() at time zone 'utc')::date), m.cpu_ms
from private.indexing_cpu_months as m;

-- Indexing stops once the last 30 days have used this much CPU time: half of
-- the 4 hours Vercel Hobby includes. Search keeps working.
create function private.indexing_cpu_budget_ms()
returns bigint
language sql
immutable
set search_path = ''
as $$
  select 2::bigint * 60 * 60 * 1000;
$$;

-- CPU time used in the last 30 days. Today is only partly over, so this adds
-- up today and the 30 days before it: never less than Vercel counts.
create function private.indexing_cpu_used_ms()
returns bigint
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(d.cpu_ms), 0)::bigint
  from private.indexing_cpu_days as d
  where d.day >= (now() at time zone 'utc')::date - 30;
$$;

revoke all on function private.indexing_cpu_budget_ms() from public, anon, authenticated;
revoke all on function private.indexing_cpu_used_ms() from public, anon, authenticated;

-- Raises when the budget is used up. Uploads, imports, retries and re-indexing
-- call it before they create work.
create or replace function private.assert_indexing_budget()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.indexing_cpu_used_ms() >= private.indexing_cpu_budget_ms() then
    raise exception 'The demo has used its indexing budget for the last 30 days. Room opens up as older days drop out.'
      using errcode = 'P0001', hint = 'indexing_budget';
  end if;
end;
$$;

-- Adds CPU time spent on a job to its run and to today's total. Called once
-- per request, whatever the outcome, so a lease isn't needed.
create or replace function public.ingest_record_cpu(p_job_id uuid, p_cpu_ms bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_cpu_ms is null or p_cpu_ms <= 0 then
    return;
  end if;

  update public.indexing_runs as r
  set cpu_ms = r.cpu_ms + p_cpu_ms
  where r.id = (
    select r2.id from public.indexing_runs as r2
    where r2.job_id = p_job_id
    order by r2.started_at desc
    limit 1
  );

  insert into private.indexing_cpu_days (day, cpu_ms)
  values ((now() at time zone 'utc')::date, p_cpu_ms)
  on conflict (day) do update set cpu_ms = private.indexing_cpu_days.cpu_ms + excluded.cpu_ms;
end;
$$;

drop table private.indexing_cpu_months;
drop function private.monthly_indexing_cpu_budget_ms();
