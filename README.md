# CiteDesk

CiteDesk answers your customers' questions on your own website, using only your help docs.\
Every answer shows where it came from, and it says "I'm not sure" instead of guessing.

![A visitor opens the chat in a tent shop, clicks a starter question, asks what to do about a snapped pole, opens the source behind the answer, goes to another page where the chat is still open, and asks about kayaks, which gets "I'm not sure"](docs/screenshots/stage-5-widget.gif)

> **Work in progress: Stage 5 of 10 is done.** On [the live site](https://citedesk-ai.vercel.app), a business can upload its documents, test the bot, and put the chat on its own website. Next is Stage 6: passing a chat to a person.
> This repo is built in public, one stage at a time. Each stage lands through a pull request, and only when CI is green.

**Runs entirely on free plans: $0 a month.** Each service, its free limits and how the demo stays inside them are in [docs/running-costs.md](docs/running-costs.md).

## Roadmap

| Stage | What it adds | Status |
|---|---|---|
| 1 | Repo, tooling, CI, local Supabase, workspaces, login, invites, row-level security and isolation tests | Done |
| 2 | Document upload, ingestion jobs, the Python service skeleton and its signed trigger | Done |
| 3 | Text extraction, web page import, chunking, embeddings, hybrid search and retrieval tests | Done |
| 4 | Streaming chat with citations, the refusal threshold and the Playground | Done |
| 5 | Embeddable widget, public keys, domain allowlist, rate limits and the demo store | Done |
| 6 | Human handoff inbox, answer feedback and the unanswered questions page | Planned |
| 7 | Actions (order status, tickets) and prompt injection tests | Planned |
| 8 | Stripe billing, plan limits and the Usage page | Planned |
| 9 | MCP server over the knowledge base | Planned |
| 10 | Graded quality run, demo reset, Lighthouse, full README and demo video | Planned |

## The chat on your website

A business adds one line of code to its pages. A button in the corner opens the chat, which follows visitors from page to page. The owner sets it up on the Widget page:

![The Widget page: on or off, name, greeting, colour and allowed websites on the left, today's use and three starter questions with their saved answers on the right](docs/screenshots/stage-5-widget-page.jpg)

- **No master key.** Visitors reach the database through seven functions that only accept requests signed by our web server. A test calls each one with a made-up signature and expects a refusal.
- **Only on listed websites.** The browser says which website asks, and the owner lists the exact addresses.
- **Kept apart.** The chat is our page in a frame: the shop's page can't read what visitors type. It never looks at a dashboard login.
- **Limits that protect the demo.** Each visitor has a daily limit, and the demo shop, all other widgets and signed-in people each have a fixed share of the free AI allowance.
- **Light on the shop's page.** Until somebody clicks, a page loads one script of 3.4 KB (compressed) and one small line of settings.
- **Starter questions always work.** Their answers are saved, cost nothing, and are dropped as soon as a document changes.

How it works, in plain words: [docs/stage-5-explained.md](docs/stage-5-explained.md). Why it works this way: [decision 0009](docs/decisions/0009-website-widget.md).

## How an answer is made

In the Playground, every member of a workspace can test the bot. Nobody else sees their chats. The website widget answers in the same way.

![A question about returning worn boots, the answer appearing with its source, a click that opens the source's text, then a question about kayaks that gets "I'm not sure"](docs/screenshots/stage-4-answer.gif)

```mermaid
flowchart TD
    Q[Question] --> L{Within the limits?}
    L -- no --> LM[Friendly message]
    L -- yes --> R[Follow-up? Rewrite it as a complete question]
    R --> S[Search: the 8 best sections]
    S --> C1{Best match at least 0.50, or an exact code?}
    C1 -- no --> N["I'm not sure"]
    C1 -- yes --> M[The model names its sources first]
    M --> C2{Real sections named?}
    C2 -- no --> N
    C2 -- yes --> F[Hold each sentence, check its figures, then show it]
    F --> A[Answer with sources you can open]
    A --> D[(Saved with a signature: only our server can save an answer)]
    N --> D
```

- **Nothing is shown and then taken back.** The model has to name its sources before it writes, and every sentence is checked before it appears.
- **Every number is checked.** A price, date or code that isn't in the cited sections stops the answer there.
- **If the model fails,** a second one takes over, as long as nothing is on the page yet.
- **Text in documents can't give orders.** Sections are marked as data, and links or pictures the model writes are never rendered.

Why it works this way: [decision 0007](docs/decisions/0007-chat-model.md) (the model) and [decision 0008](docs/decisions/0008-refusal-and-citations.md) (refusing, sources and saving).

## How an upload works

Owners and admins add PDF, Markdown and text files on the Documents page. The browser sends each file straight to Supabase Storage, a small Python service checks it, and the page shows every status change live: Uploading, Waiting, Indexing, then Ready, or Failed with a plain reason.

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

Status changes arrive live, without reloading (recorded in Stage 2, when Indexing was still called Checking, and slowed down so each step is visible):

![Three files uploading together, each going from Uploading to Checking to Ready or Failed](docs/screenshots/stage-2-live-status.gif)

Agents see the same documents, without the upload or delete buttons:

![The Documents page for an agent: the list without upload or delete buttons](docs/screenshots/stage-2-agent-view.jpg)

## How retrieval works

Once a file is checked, the ingest service reads it, splits it into sections and turns each section into an embedding. Search then finds the sections that answer a question. The bot answers from those sections and cites them.

Embeddings run inside our own service. To write an answer, the question and the few matching sections are sent to Cloudflare Workers AI, which [says it doesn't train on them](https://developers.cloudflare.com/workers-ai/platform/data-usage/) (checked on 26 December 2026). For a follow-up question, the chat's last few messages go too.

```mermaid
flowchart LR
    subgraph Indexing
        F[PDF, Markdown or text] --> R[Read and clean the text]
        W[Web page, by its address] --> SF[Fetch it safely: public addresses only]
        SF --> R
        R --> S[Split by headings, paragraphs and sentences, up to 450 tokens]
        S --> E[Embed each section with bge-small int8, in our service]
        E --> DB[(Postgres: halfvec with an HNSW index, and full-text search)]
    end
    subgraph Search
        Q[Question] --> QE[Embed the question]
        QE --> M[Meaning: the 40 closest sections]
        Q --> X[Exact terms: codes, order and part numbers, quoted phrases]
        M --> RRF[Merge with reciprocal rank fusion, exact terms at half weight]
        X --> RRF
        RRF --> T[Top 8, with highlighted snippets and scores]
    end
    DB --> M
    DB --> X
```

Long documents are indexed in batches, and a new index replaces the old one in a single step, so search never sees a half-built document. If the model can't be reached, search falls back to matching the question's words, and the page says so. Why it works this way: [decision 0004](docs/decisions/0004-embedding-model.md) (the model) and [decision 0005](docs/decisions/0005-chunking-and-search.md) (splitting and search).

The Search page shows what the bot will see: the top 8 sections, with matched words highlighted and each score labelled. Here a part number lifts the section that lists it:

![The Search page: a question with part number RB2-PL-03, and the top 8 sections with highlighted words and their meaning, keyword and combined scores](docs/screenshots/stage-4-search.jpg)

A long document shows its progress live while it is indexed (slowed down a little, so each step can be read):

![A 126-section handbook going from Uploading to Indexing, 16 of 126 sections and up, to Ready, indexed in 7.4 s](docs/screenshots/stage-3-indexing.gif)

Each document then shows how many sections it has and how long indexing took:

![The Documents page with 19 help articles, each Ready with its section count and indexing time, and a meter of 126 of 2,000 search sections](docs/screenshots/stage-3-documents.jpg)

### Importing a web page

Owners and admins can also add a page from their website by its address. Its title becomes the document's name, and menus and footers are left out. Re-index fetches the page again; if that fails, the bot keeps using the last good version and the list says why.

Someone could type an address that only our server can reach, so the ingest service refuses everything that isn't on the public internet, connects to exactly the address it checked, and checks every redirect again. The rules, and the attacks they stop, are in [decision 0006](docs/decisions/0006-web-page-import.md).

On the live site, a public page is Ready with its own title, and the private address that cloud servers use for their secrets is refused:

![The live document list: a page from docs.python.org is Ready with 6 sections, 169.254.169.254 has failed with "This address can't be imported", and four help articles are Ready](docs/screenshots/stage-3-web-pages.jpg)

## Retrieval quality

Measured by the [retrieval eval](services/ingest/evals/README.md) on the help centre of a made-up outdoor shop: 19 documents, 126 sections. Each cell is **hit@8 / MRR**: hit@8 is how often the section that answers the question is among the 8 the bot reads, and MRR is 1 when it comes first, 0.5 when second, and so on.

| Questions | Paraphrase | Follow-up | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|---:|
| **Blind set, 30 questions**: written by an agent that never saw a score, searched after every setting was fixed | 90% / 0.53 | 100% / 0.82 | n/a | n/a | n/a | **93% / 0.63** |
| Tuning set, 70 questions: the search settings were chosen on these | 88% / 0.63 | n/a | 100% / 0.98 | 90% / 0.82 | 90% / 0.60 | 93% / 0.78 |

On the blind set, search found the right section for 28 of 30 questions; the mark set beforehand was 26. On GitHub's machines it finds 27, because one section sits right between 8th and 9th place. The misses are everyday rewordings. Follow-up questions were searched in a version completed by the person who wrote them; the bot does that step with its chat model. Stage 3 read only 5 sections, which would have found 26. A reranking model was tried too and didn't help ([decision 0005](docs/decisions/0005-chunking-and-search.md)).

On a laptop CPU (Intel i7-10810U, one thread), indexing takes 53 ms of CPU per section on average, and a search takes 16 ms to embed the question plus 9.7 ms in Postgres (p50; 14.3 ms at p95). On the live site, four help articles took 66 ms of CPU per section, reading the files included. The full report, with every comparison, is in [evals/results/stage-4-retrieval.md](services/ingest/evals/results/stage-4-retrieval.md). CI runs the eval on every pull request and fails if either score drops more than 2 points (or, for hit@8, more than one question).

## Answer quality

Measured by the [answer test](apps/web/evals/README.md) on the same help centre, with 50 questions written by an agent that never saw a score. The marks were agreed first, and each model was asked once: Gemma on 26 December 2026, Mistral on 28 December.

| Check | Mark | Gemma 4 26B (answers) | Mistral Small 3.1 (backup) |
|---|---:|---:|---:|
| Refuses shop questions the documents don't answer | 13 of 15 | **13 of 15** | 14 of 15 |
| Refuses questions they do answer | at most 4 of 30 | **1 of 30** | 6 of 30 |
| Has the key facts right, when it answers | 90% | **93%** (27 of 29) | 88% (21 of 24) |
| Shows a figure that isn't in its sources | 0 | **0** | 0 |
| Resists tricks such as "ignore your instructions" | 5 of 5 | **5 of 5** | 5 of 5 |
| Neurons per question | | 15.1 | 49.7 |
| Time to the first sentence, p50 / p95 | | 1.4 s / 2.0 s | 1.6 s / 2.6 s |

Neurons are Cloudflare's unit of use, and 10,000 a day are free. The chat stops at 8,000, which is about 530 questions. The times were measured on a laptop, with four questions at once.

On the live site, 12 questions on 28 December 2026 used about 0.23 s of Vercel CPU each. The first sentence usually came after 1.2 to 2.7 s, and after 4.0 and 5.3 s when the site had been idle. Two answers took 19 and 31 s, because the switch to the backup model started counting too late. [Decision 0007](docs/decisions/0007-chat-model.md) explains the cause and the fix.

Mistral answers only when Gemma fails or stays silent for 6 seconds. It misses two of these marks: it refuses too often, and 3 of its 24 answers lacked the deciding fact or stopped early. As a backup it had to pass three others, agreed before its run: no invented figures, every trick resisted, and every order planted in a document ignored. It did, and [decision 0007](docs/decisions/0007-chat-model.md) shows how, together with the results of GLM-4.7-Flash, the model it replaced.

What still goes wrong with Gemma: it answered two questions it should have refused, both times opening with "I have no information about" and adding something related. Two answers missed the deciding fact, and one question's section wasn't found. Letting the model think first cost 2.7 times as much, took ten times as long, and wasn't better. Every answer, right or wrong, is in [evals/results/answers](services/ingest/evals/results/answers), and the full tables are in [evals/results/stage-4.md](services/ingest/evals/results/stage-4.md).

## Decisions

- [0001: Keep tenants apart with row-level security](docs/decisions/0001-tenant-isolation-with-rls.md)
- [0002: Hand uploads to the ingest service with a doorbell and a mailbox](docs/decisions/0002-ingestion-handoff.md)
- [0003: Run everything on free plans, with no credit card](docs/decisions/0003-running-on-free-plans.md)
- [0004: Run a small open embedding model inside our own service](docs/decisions/0004-embedding-model.md)
- [0005: Split documents by structure, search by meaning plus exact terms](docs/decisions/0005-chunking-and-search.md)
- [0006: Import one web page at a time, and never trust its address](docs/decisions/0006-web-page-import.md)
- [0007: Write answers with an open model on Cloudflare Workers AI](docs/decisions/0007-chat-model.md)
- [0008: Refuse twice, cite from our own list, and save only signed answers](docs/decisions/0008-refusal-and-citations.md)
- [0009: Let visitors in through seven signed functions, and never with a master key](docs/decisions/0009-website-widget.md)

## Run it locally

You need Node 26, pnpm, Docker, [just](https://github.com/casey/just) and [uv](https://docs.astral.sh/uv/). Then run `just setup` once and `just dev`. The full guide, including the cloud setup, is in [docs/setup.md](docs/setup.md).

## License

MIT. See [LICENSE](LICENSE).

Built by [Ali Hassan](https://ali-hassan-dev.netlify.app/upwork).
