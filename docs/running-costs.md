# Running costs

**Cost today: $0 a month.** Every service runs on a free plan with no credit
card on file. The reasons are in
[decision 0003](decisions/0003-running-on-free-plans.md).

Limits below are from each provider's pricing and limits pages in December
2026. Check the links before relying on them; providers change their plans.

## Services

| Service | Used for | Plan | Card needed | Cost |
| --- | --- | --- | --- | --- |
| [Vercel](https://vercel.com/pricing) | Web app and ingest service (two projects) | Hobby | No | $0 |
| [Supabase](https://supabase.com/pricing) | Postgres, auth, Storage, Realtime, Cron, Vault | Free | No | $0 |
| [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) | The chat models | Free | No (none asked at sign-up, 26 December 2026) | $0 |
| [GitHub Actions](https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions) | CI, daily health check, nightly backup | Free for public repositories | No | $0 |

## The limits that matter, and how we stay inside them

### Supabase Free

| Limit | Free allowance | How we stay inside it |
| --- | --- | --- |
| Database size | 500 MB | Sections are what grow: about 6.8 KB each, indexes included (measured by the [retrieval eval](../services/ingest/evals/results/stage-3.md)). New uploads stop at 40,000 sections across the whole demo, about 265 MB. Each free workspace holds at most 2,000 sections, each document at most 800. |
| File storage | 1 GB | New uploads stop once all stored files reach 800 MB. Each workspace holds at most 50 MB, each file at most 10 MB. Deleted documents' files are removed by the sweep. |
| Egress | 5 GB a month | Files are downloaded once, by the ingest service, to be checked. Nobody downloads originals in Stage 2. |
| Realtime | 200 concurrent connections, 2 million messages a month | One small message per status change, sent only to members of that workspace. |
| Inactivity | The project pauses after 7 days without activity | The daily [health check](../.github/workflows/health.yml) makes a real database request through the service's `/readyz`. |

### Vercel Hobby

The two projects share one Hobby account's allowance.

| Limit | Free allowance | How we stay inside it |
| --- | --- | --- |
| Function invocations | 1,000,000 in any 30 days | One doorbell per upload or page import, capped together at 20 an hour per person. Cron calls the sweep only when something is due, not every minute. |
| Active CPU | 4 hours in any 30 days | Indexing is the big user. See "The indexing budget" below. |
| Stored functions | 10 GB, and every deployment counts for 30 days | The ingest service is only deployed when its own files change. Over the limit, new deployments can be blocked; the live site keeps running. |
| Request length | 300 seconds | Our limit is 60 seconds per request; the sweep stops itself at 50. |
| What happens at the limit | The account is paused and nothing is billed. It [stays paused](https://vercel.com/docs/functions/usage-and-pricing) until you contact Vercel, so we must never get there. | The upload limits above keep normal demo use far below it, and the indexing budget stops the one thing that could reach it. |
| Terms | Personal, non-commercial use | Fine for a portfolio demo. See "What to upgrade first". |

### The indexing budget

Measured by the [retrieval eval](../services/ingest/evals/results/stage-3.md)
on a laptop CPU (Intel i7-10810U), one thread, as the service runs:

| Work | CPU time |
| --- | --- |
| Embedding one section (int8 model) | 50 ms on average, 94 ms at p95 |
| Reading and splitting 19 help-centre documents | 141 ms in total |
| Embedding one search question | 16 ms |

Measured on the live site on 23 December 2026, everything included
(downloading, checking, splitting and embedding):

| Work | CPU time |
| --- | --- |
| Four Markdown help articles, 24 sections | 66 ms per section |
| One web page, 6 sections, fetched and cleaned first | 1.5 s in total |

This is a small sample. It is about a third above the laptop's figure, which
covers the embedding only.

New indexing stops once the last 30 days have used **2 hours** of CPU, half
of Vercel Hobby's 4. People then see "The demo has used its indexing budget
for the last 30 days. Room opens up as older days drop out." Search keeps
working, and the other 2 hours are left for searches, page views and the
sweep.

It counts 30 days and not the calendar month because Vercel does. With a
budget that reset on the 1st, 2 hours at the end of one month and 2 more at
the start of the next would have used all 4.

At the live speed, 2 hours is about 108,000 sections. Re-indexing every
section the demo can hold (40,000) would take about 44 minutes. The service
records the CPU time each run really used, and the budget counts that, so a
slower machine can't push it over.

### What the chat uses on Vercel

Measured on the live site on 28 December 2026, from Vercel's Functions page,
over 11 questions:

| Work | CPU time |
| --- | --- |
| Answering, in the web app | 177 ms per question |
| Embedding the question, in the ingest service | 52 ms per question |

That is about 0.23 s per question. If the chat used all of its daily allowance
(about 530 questions, see below) on each of 30 days, it would need about 1 hour
of CPU. With the 2 hours for indexing, that is 3 of Vercel's 4.

Page views come on top, and nothing limits them. In the same test they used more
than the answers did, about 0.4 s per question, because the page was opened again
before almost every one. At that rate, a chat and an indexing budget that are
both used up every day would pass the 4 hours. Real use is far below this, but
Stage 5 has to look at it again: the widget brings visitors who aren't signed in.

### Cloudflare Workers AI

| Limit | Free allowance | How we stay inside it |
| --- | --- | --- |
| Neurons (their unit of use) | 10,000 a day, from 00:00 UTC | Chat stops at 8,000 with "The demo has used up today's free AI allowance. It starts again at 00:00 UTC." The rest is for the daily health check and the [answer test](../apps/web/evals/README.md), which stops at 1,900. |
| What happens at the limit | Calls fail and nothing is billed | We stop before it. If it happens anyway, people see the same message. |

A question uses 15 neurons on average
([measured](../services/ingest/evals/results/stage-4.md)), so 8,000 is about 530
questions a day. Before a model is called, the most it can use is reserved, so
many questions at once can't overshoot: 73 neurons for Gemma, 226 for the
backup, and only when the backup is needed. The real use replaces that when the
answer is saved.

| Who | Limit | Where the number is |
| --- | --- | --- |
| One person, all their workspaces together | 20 questions an hour, 60 a day | `private.chat_limits` |
| One person, all their workspaces together | 1,000 neurons a day, open reservations included | `private.chat_person_daily_neurons` |
| One workspace | 100 questions a day | `private.chat_limits` |
| Everyone together | 8,000 neurons a day | `private.chat_daily_neurons` |

Every day here starts at 00:00 UTC, like Cloudflare's. The page says when that is
in the person's own time zone. Each number is in one database function, so
changing it is a migration of a few lines.

**For Stage 5: these limits don't fit visitors.** People who use the website
widget or "Try the demo" may share one account or have none. If they share one,
they would all share its 60 questions and 1,000 neurons, and one visitor could
use them up for the rest. So Stage 5 needs:

- a limit per visitor;
- a limit for the whole public demo;
- a part of the 8,000 that only signed-in people can use, so a busy demo can't
  stop the Playground.

### GitHub Actions

| Limit | Allowance | Note |
| --- | --- | --- |
| Minutes | Free on standard runners for public repositories | CI runs on every pull request, including the retrieval eval (it downloads the model once, then reuses a cache). |
| Artifacts | Backups kept 7 days | Encrypted with age before upload, because anyone signed in to GitHub can download a public repository's artifacts. |
| Scheduled workflows | Turned off after 60 days without repository activity | Any push or merged pull request resets the clock. |

## What to upgrade first

1. **Vercel Pro, before taking real payments.** Hobby is for non-commercial
   use, so the web project moves to Pro when Stripe billing goes live in
   Stage 8.
2. **Supabase Pro**, when the database passes about 400 MB, stored files pass
   the 800 MB cap, or a paused project would hurt real users. Pro has no
   inactivity pause and includes daily backups.
3. **The ingest service's Vercel plan**, only if real customers need more
   indexing than the 2 hours in 30 days the demo allows itself.

## What the demo has used

From each provider's Usage page on 23 December 2026:

| Service | What | Used | Free limit |
| --- | --- | --- | --- |
| Vercel, last 30 days | Active CPU | 1 min 46 s | 4 hours |
| Vercel, last 30 days | Function invocations | 1,060 | 1,000,000 |
| Vercel, last 30 days | Data transfer | 45 MB | 100 GB |
| Vercel | Stored functions | 1.73 GB | 10 GB |
| Supabase | Database size | 31 MB | 500 MB |
| Supabase, since 15 December | Realtime messages | 98 | 2,000,000 |

## Checking usage

- Vercel: Dashboard, Usage (per account).
- Supabase: Organization, Usage.
- Cloudflare: Workers AI, in the dashboard.
- GitHub: the repository's Actions tab, and Settings, Billing.
