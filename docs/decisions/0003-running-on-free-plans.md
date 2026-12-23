# 0003: Run everything on free plans, with no credit card

- Status: accepted
- Decided in: Stage 2 (December 2026)

## Context

CiteDesk is a public demo. It should cost nothing to run and need no credit
card on any service. A free plan that bills automatically when you pass a
limit is not acceptable, and neither is one whose limits could take the demo
down.

## Decision

| Part | Where it runs | Plan |
| --- | --- | --- |
| Web app | Vercel project `citedesk-ai` | Hobby |
| Ingest service (Python) | Vercel project with Root Directory `services/ingest` | Hobby |
| Database, auth, files, live updates, Cron | Supabase | Free |
| CI, daily health check, nightly backup | GitHub Actions (public repository) | Free |

Vercel Hobby supports Python 3.14 and FastAPI, needs no card, and pauses
instead of billing when a limit is reached. Requests can run for minutes, so
our 60 second limit leaves room. After a quiet spell the first request is
slower, because Vercel starts the service again, but it is still answered.

Guardrails that keep the demo inside the free limits:

- Per workspace: at most 25 documents and 50 MB. Per person: at most 20
  uploads an hour. All enforced in the database when an upload starts.
- Across the whole project, new uploads stop at 800 MB of stored files, well
  below Supabase Free's 1 GB.
- Files are capped at 10 MB, and the service reads at most 10 MB plus one
  byte into memory.
- Cron only calls the service when something is due.
- A daily health check makes one real Supabase request, which keeps the free
  project from pausing after 7 days without activity.
- A nightly encrypted backup, checked by restoring it, so a lost project can
  be rebuilt.

## Options considered

| Option | Why not |
| --- | --- |
| Fly.io | Needs a credit card. |
| Google Cloud Run | Needs a billing account. |
| Render free web service | Sleeps when idle; the first doorbell after a quiet spell would time out. |
| Koyeb | Places a hold on a card. |
| **Vercel Hobby (chosen)** | No card, pauses instead of billing, and the web app already lives there. |

## Consequences

- Cost today: $0 a month. See [running-costs.md](../running-costs.md) for each
  limit and how we stay inside it.
- Vercel Hobby is for personal, non-commercial use. Before CiteDesk takes real
  payments (Stage 8), the web project moves to Vercel Pro.
- Supabase Free pauses after a week without activity. The health check
  prevents that, but GitHub turns off scheduled workflows in public
  repositories after 60 days without repository activity, so the project
  needs a commit or merged pull request at least every two months.
- The service has no background work and no long jobs. Stage 3 may need to
  raise the 60 second limit for large PDFs; Hobby allows it.
