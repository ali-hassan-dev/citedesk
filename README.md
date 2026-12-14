# CiteDesk

CiteDesk answers your customers' questions on your own website, using only your help docs.\
Every answer shows where it came from, it says "I'm not sure" instead of guessing, and it passes the chat to a person when it should.

> **Work in progress: Stage 2 of 10 is done.**
> This repo is built in public, one stage at a time. Each stage lands through a pull request, and only when CI is green.

**Runs entirely on free plans: $0 a month.** Each service, its free limits and how the demo stays inside them are in [docs/running-costs.md](docs/running-costs.md).

## Roadmap

| Stage | What it adds | Status |
|---|---|---|
| 1 | Repo, tooling, CI, local Supabase, workspaces, login, invites, row-level security and isolation tests | Done |
| 2 | Document upload, ingestion jobs, the Python service skeleton and its signed trigger | Done |
| 3 | Text extraction, chunking, embeddings, hybrid search and retrieval tests | Planned |
| 4 | Streaming chat with citations, the refusal threshold and the Playground | Planned |
| 5 | Embeddable widget, public keys, domain allowlist, rate limits and the demo store | Planned |
| 6 | Human handoff inbox, answer feedback and the unanswered questions page | Planned |
| 7 | Actions (order status, tickets) and prompt injection tests | Planned |
| 8 | Stripe billing, plan limits and the Usage page | Planned |
| 9 | MCP server over the knowledge base | Planned |
| 10 | Graded quality run, demo reset, Lighthouse, full README and demo video | Planned |

## How an upload works

Owners and admins add PDF, Markdown and text files on the Documents page. The browser sends each file straight to Supabase Storage, a small Python service checks it, and the page shows every status change live: Uploading, Waiting, Checking, then Ready, or Failed with a plain reason.

```mermaid
sequenceDiagram
    actor Owner as Owner or admin
    participant Web as Web app
    participant DB as Postgres
    participant Files as Storage
    participant Ingest as Ingest service
    participant Cron as Supabase Cron

    Owner->>Web: Choose files
    Web->>DB: start_document_upload checks role and limits
    Web-->>Owner: Signed upload link
    Owner->>Files: Upload the file directly
    Owner->>Web: Upload finished
    Web->>DB: queue_document records the real size and adds a job
    Web-)Ingest: Signed doorbell with the job id only
    Ingest->>DB: Claim the job with a 5 minute lease
    Ingest->>Files: Download (10 MB cap) and hash
    Ingest->>DB: Ready, or Failed with a reason
    DB-)Owner: Live status on the workspace's private channel
    loop Every minute
        Cron->>DB: Is anything due?
        opt Retries, expired leases, files to delete, stuck uploads
            Cron-)Ingest: Signed sweep
            Ingest->>DB: Work through due items for up to 50 seconds
        end
    end
```

If a doorbell is lost, the Cron safety net picks the job up within about a minute. Why it works this way: [decision 0002](docs/decisions/0002-ingestion-handoff.md).

![The Documents page: usage meters, the drop zone, and documents that are Ready or Failed with a plain reason](docs/screenshots/stage-2-documents.jpg)

Status changes arrive live, without reloading (slowed down here so each step is visible):

![Three files uploading together, each going from Uploading to Checking to Ready or Failed](docs/screenshots/stage-2-live-status.gif)

Agents see the same documents, without the upload or delete buttons:

![The Documents page for an agent: the list without upload or delete buttons](docs/screenshots/stage-2-agent-view.jpg)

## Decisions

- [0001: Keep tenants apart with row-level security](docs/decisions/0001-tenant-isolation-with-rls.md)
- [0002: Hand uploads to the ingest service with a doorbell and a mailbox](docs/decisions/0002-ingestion-handoff.md)
- [0003: Run everything on free plans, with no credit card](docs/decisions/0003-running-on-free-plans.md)

## Run it locally

You need Node 26, pnpm, Docker, [just](https://github.com/casey/just) and [uv](https://docs.astral.sh/uv/). Then run `just setup` once and `just dev`. The full guide, including the cloud setup, is in [docs/setup.md](docs/setup.md).

## License

MIT. See [LICENSE](LICENSE).

Built by [Ali Hassan](https://ali-hassan-dev.netlify.app/upwork).
