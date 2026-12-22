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
| Function invocations | 1,000,000 a month | One doorbell per upload or page import, capped together at 20 an hour per person. Cron calls the sweep only when something is due, not every minute. |
| Active CPU | 4 hours a month | Indexing is the big user. See "The indexing budget" below. |
| Request length | 300 seconds | Our limit is 60 seconds per request; the sweep stops itself at 50. |
| What happens at the limit | Projects pause until the next month; nothing is billed | The upload limits above keep normal demo use far below it. |
| Terms | Personal, non-commercial use | Fine for a portfolio demo. See "What to upgrade first". |

### The indexing budget

Measured by the [retrieval eval](../services/ingest/evals/results/stage-3.md)
on a laptop CPU (Intel i7-10810U), one thread, as the service runs:

| Work | CPU time |
| --- | --- |
| Embedding one section (int8 model) | 50 ms on average, 94 ms at p95 |
| Reading and splitting 19 help-centre documents | 141 ms in total |
| Embedding one search question | 16 ms |

New indexing stops for the month once it has used **2 hours** of CPU, half
of Vercel Hobby's 4. People then see "The demo's indexing budget for this
month is used up. It resets on the 1st." Search keeps working, and the other
2 hours are left for checking files, searches and the sweep.

At the measured speed, 2 hours is about 144,000 sections at the average and
76,000 at p95: re-indexing every section the demo can hold (40,000) fits
with room to spare. Vercel's CPUs may be slower than this laptop. That can't
cause a bill: the service records the CPU time each run really used, and the
budget counts that.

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
   indexing than the 2 hours a month the demo allows itself.

## Checking usage

- Vercel: Dashboard, Usage (per account).
- Supabase: Project, Settings, Usage.
- GitHub: the repository's Actions tab, and Settings, Billing.
