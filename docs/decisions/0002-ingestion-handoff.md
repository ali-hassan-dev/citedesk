# 0002: Hand uploads to the ingest service with a doorbell and a mailbox

- Status: accepted
- Decided in: Stage 2 (December 2026)

## Context

After a business uploads a help document, a Python service has to check it
(and, from Stage 3, read and index it). The web app and the service run as
separate Vercel projects on the free Hobby plan, so:

- there is no always-on worker: each request does its work and returns;
- Vercel doesn't document running Python code after a response is sent;
- a request to the service can be lost (a deploy, a timeout, a cold start).

The handoff must never lose a document, never process one twice at the same
time, and must not cost anything extra.

## Decision

**The mailbox:** every document to process gets a row in
`public.ingestion_jobs`, saved in the same transaction that queues the
document. The job is the source of truth, so nothing is lost if a request
fails.

**The doorbell:** right after queueing, the web app sends
`POST /v1/jobs {"job_id": ...}` to the service from Next.js `after()`, once
the browser already has its response. It waits up to 60 seconds and only
logs failures.

**The safety net:** Supabase Cron runs `private.ring_ingest_if_due()` every
minute. It checks in SQL whether anything is waiting (queued jobs past their
retry time, expired leases, files to delete, uploads stuck for 2 hours). Only
then does it call `POST /v1/sweep` through `pg_net`. The sweep works through
due items one at a time for up to 50 seconds.

**Claims and leases:** the service claims a job with `FOR UPDATE SKIP LOCKED`
and gets a lease: a fresh `lease_id`, valid for 5 minutes. Completing or
failing a job needs that `lease_id`, so a cut-off attempt can never overwrite
a newer one. If a request dies mid-job, the lease runs out and the sweep
claims the job again.

**Retries:** temporary errors (network, Supabase 5xx, timeouts) retry after
1 minute, then after 5. After 3 attempts the document fails with
`processing_failed`, and owners and admins get a Retry button. Problems with
the file itself (empty, wrong type, not UTF-8, too large) fail at once,
because retrying would give the same result.

**Signing:** every request to the service is signed with
[Standard Webhooks](https://www.standardwebhooks.com) (HMAC-SHA256, 5 minute
tolerance, constant-time comparison). The web app and the service use the
official libraries; the database signs in SQL with `pgcrypto`. All three are
tested against the same vectors. The body only ever carries a job id, or
nothing for a sweep: the service never accepts a path or a URL.

## Options considered

| Option | Trade-off |
| --- | --- |
| **Our own jobs table (chosen)** | Job state sits next to the document under the same RLS rules, it is tested with pgTAP like everything else, and leases and `SKIP LOCKED` claims are explicit and visible. We write and maintain the claim logic ourselves. |
| pgmq (Supabase Queues) | Also runs inside the same Postgres, so it adds no new service. But queue messages live apart from the document's state, and visibility timeouts would replace leases we can test and reason about directly. A good choice if job volume grows a lot. |
| Database webhooks to an Edge Function | Edge Functions run Deno, and Stage 3 needs Python libraries. |
| A long-running worker polling the table | Needs an always-on host. The free ones either need a card or go to sleep. |
| A hosted queue service (Inngest, QStash) | Another account and another set of limits to watch, for something Postgres already does. |
| GitHub Actions on a schedule as the safety net | Every 5 minutes at best. Kept as the fallback if Cron or `pg_net` is ever unavailable. |

## Consequences

- If the doorbell is lost, a document waits at most about a minute.
- When nothing is due, Cron runs a cheap SQL check and sends no request, so
  the free invocation allowance is spent only on real work.
- Every attempt is short (a 60 second limit), so one slow file can't block
  the service.
- Status changes reach the browser through Realtime Broadcast on a private
  topic per workspace; only members can listen.
- The signing secret lives in three places (web app, service, Vault). The
  service also accepts `INGEST_SIGNING_SECRET_PREVIOUS`, so it can be rotated
  without downtime.
