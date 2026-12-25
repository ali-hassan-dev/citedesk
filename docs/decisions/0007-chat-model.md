# 0007: Write answers with an open model on Cloudflare Workers AI

- Status: proposed. The provider is decided. Which model comes first is
  decided by the measurements described below.
- Decided in: Stage 4 (December 2026)

## Context

Embeddings run inside our own service, but a model that writes good answers is
too big for a free server. So the chat needs a hosted model that costs nothing,
needs no credit card (decision 0003), and can never take the demo down when a
free limit is reached.

## Decision

- **Provider:** Cloudflare Workers AI, on its free plan: 10,000 "neurons" a
  day (their unit of use), counted from 00:00 UTC. Over that, calls fail and
  nothing is billed. We stop at 8,000 with a friendly message.
- **Two models:** Gemma 4 26B and GLM-4.7-Flash. One answers. The other steps
  in when the first is retired, moved to the paid plan, overloaded or silent,
  but only while nothing is on the page yet.
- **No thinking.** Both models can reason before they answer. It is billed
  like text and delays the first word, so it is switched off.
- **One file:** models, prices and their order are in
  `apps/web/src/lib/chat/models.ts`.
- **A daily check** asks both models for one word, so a retired model is
  noticed within a day, by email.
- **Claude Haiku 5.5 is an option, off by default.** It needs a prepaid key,
  costs money, and sends the text to Anthropic instead of Cloudflare.

## How the first model is chosen

Written down before the first run:

1. Both models answer the same 80 tuning questions, with thinking off. A small
   sample is also run with thinking on.
2. The better one comes first. **If they are close, it is Gemma 4 26B**, even
   though it costs more per answer: Cloudflare recommended it in November as a
   replacement for smaller retired models, while newer GLM models already need
   a paid billing method.
3. The blind questions are then asked once, and the result is published
   against the marks in the [answer test](../../apps/web/evals/README.md).

## Evidence

Not measured yet. The tables will be in `services/ingest/evals/results/stage-4.md`.

## What leaves our service

To write an answer, the question and the few matching sections are sent to
Cloudflare Workers AI. For a follow-up question, the chat's last few messages
go too, so it can be rewritten as a complete question. Cloudflare
[says it doesn't train on them](https://developers.cloudflare.com/workers-ai/platform/data-usage/)
and doesn't keep them once a normal request is answered (checked on
26 December 2026).

## Options considered

| Option | Why not |
| --- | --- |
| A paid API as the default | Needs a card, and a busy day would cost money. |
| A model on our own server | Too big and too slow for the free plans we use. |
| Several free providers behind each other | More accounts, more terms to read, and customer text would go to more companies. |

## Consequences

- The free allowance limits the whole demo, not one workspace. The limits per
  person and per workspace keep one of them from using it up.
- A model can disappear with little warning. The backup and the daily check
  are there for that, and changing the model is a change to one file.
