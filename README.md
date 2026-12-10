# CiteDesk

An AI support agent for businesses. Upload your help docs and CiteDesk answers your customers on your own website. Every answer cites its source, the bot says "I'm not sure" instead of guessing, and it hands the conversation to a human when it should.

> **Work in progress: Stage 1 of 10 is done.**
> This repo is built in public, one stage at a time. Each stage lands through a pull request, and only when CI is green.

## Roadmap

| Stage | What it adds | Status |
|---|---|---|
| 1 | Repo, tooling, CI, local Supabase, workspaces, login, invites, row-level security and isolation tests | Done |
| 2 | Document upload, ingestion jobs, the Python service skeleton and its signed trigger | Planned |
| 3 | Text extraction, chunking, embeddings, hybrid search and retrieval tests | Planned |
| 4 | Streaming chat with citations, the refusal threshold and the Playground | Planned |
| 5 | Embeddable widget, public keys, domain allowlist, rate limits and the demo store | Planned |
| 6 | Human handoff inbox, answer feedback and the unanswered questions page | Planned |
| 7 | Actions (order status, tickets) and prompt injection tests | Planned |
| 8 | Stripe billing, plan limits and the Usage page | Planned |
| 9 | MCP server over the knowledge base | Planned |
| 10 | Graded quality run, demo reset, Lighthouse, full README and demo video | Planned |

## Run it locally

You need Node 26, pnpm, Docker and [just](https://github.com/casey/just). Then run `just setup` once and `just dev`. The full guide, including the cloud setup, is in [docs/setup.md](docs/setup.md).

## License

MIT. See [LICENSE](LICENSE).

Built by [Ali Hassan](https://ali-hassan-dev.netlify.app/upwork).
