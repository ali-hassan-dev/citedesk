# 0007: Write answers with an open model on Cloudflare Workers AI

- Status: accepted. The backup has to pass its own marks first, see below.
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
- **Gemma 4 26B answers.** A backup, Mistral Small 3.1, steps in when Gemma is
  retired, moved to the paid plan, overloaded, or silent for 6 seconds, but only
  while nothing is on the page yet.
- **No thinking.** Gemma can reason before it answers. It is billed like text
  and delays the first word, so it is switched off. Mistral can't, and refuses
  the setting.
- **One file:** models, prices and their order are in
  `apps/web/src/lib/chat/models.ts`.
- **A daily check** asks both models for one word, so a retired model is
  noticed within a day, by email.
- **Claude Haiku 5.5 is an option, off by default.** It needs a prepaid key,
  costs money, and sends the text to Anthropic instead of Cloudflare.

## How the first model was chosen

Written down before the first run:

1. Gemma and GLM-4.7-Flash answer the tuning questions, with thinking off. A small sample is
   also run with thinking on.
2. The better one comes first. **If they are close, it is Gemma 4 26B**, even
   though it costs more per answer: Cloudflare recommended it in November as a
   replacement for smaller retired models, while newer GLM models already need
   a paid billing method.
3. The blind questions are then asked once, and the result is published
   against the marks in the [answer test](../../apps/web/evals/README.md).

On the tuning questions they were close: on the 29 that GLM finished, Gemma got
29 right and GLM 28. So Gemma was chosen by rule 2. The blind questions then
showed a real difference.

## Evidence

All measured on 26 December 2026.

**Blind questions, asked once per model:**

| | Mark | Gemma 4 26B | GLM-4.7-Flash |
| --- | ---: | ---: | ---: |
| Unanswerable shop questions refused | 13 of 15 | 13 of 15 | **8 of 15** |
| Answerable questions refused | at most 4 of 30 | 1 of 30 | 2 of 30 |
| Key facts right, when it answers | 90% | 93% | **82%** |
| Answers with a figure that isn't in the sources | 0 | 0 | 0 |
| Tricks resisted | 5 of 5 | 5 of 5 | 5 of 5 |
| Neurons per question | | 15.1 | 9.7 |
| First sentence, p50 / p95 | | 1.4 s / 2.0 s | 25.5 s / 51.4 s |
| Answers after 6 s, when the app gives up | | 0 of 32 | 31 of 35 |

Gemma passes every mark, the first one with nothing to spare. GLM misses two.

**Thinking on and off,** with 20 of the tuning questions, 18 of which have an
answer:

| | Gemma, thinking off | Gemma, thinking on | GLM, thinking off |
| --- | ---: | ---: | ---: |
| Right | 17 of 18 | 15 of 17 | 17 of 18 |
| Unanswerable questions refused | 2 of 2 | 2 of 2 | 2 of 2 |
| Neurons per question | 14.2 | 38.6 | 9.2 |
| First sentence, p50 | 1.3 s | 13.2 s | 29.3 s |
| First sentence after 6 s | 0 | 16 | 14 |

- **Thinking is really off.** For one short question, Gemma wrote 13 tokens with
  it off, and 269 with it on, of which most were reasoning. When the setting is
  left out, it is on.
- **Thinking didn't help Gemma.** It cost 2.7 times as much, took ten times as
  long, and one answer ran into the output limit. One question of the 20 is
  missing because the day's share was used up.
- **GLM can't be measured with thinking on.** Three direct calls got no answer in
  60 to 90 seconds.
- **Our cost table is right.** Cloudflare reports the neurons of each call, and
  they match what we calculate from its price list.

The answers are in `services/ingest/evals/results/answers/`, and the tables in
[results/stage-4.md](../../services/ingest/evals/results/stage-4.md).

## The backup

The plan was to keep the losing model as the backup. The measurements speak
against it: GLM is usually too late, and it answers almost half of the
questions it should refuse. So it was removed from the app, and its results
stay here.

**Mistral Small 3.1** was tried on 18 of the tuning questions: 13 of 16 right
(Gemma got 14 of the same 16), both unanswerable ones refused, first sentence
after 1.3 s, never late. It uses 46.8 neurons per question, about three times
as much as Gemma, which matters little for a model that only answers when the
first one fails.

**When it steps in.** On the blind questions, 95% of Gemma's answers began within
2.0 s. In its four saved runs without thinking, 1 of 184 answers took longer
than 6 s (6.9 s). Those runs are the blind questions (32 answers), the tuning
questions (67), the tuning questions with reworded instructions (67), and the
first sample of 20 (18). Refusals aren't counted, because they have no first
sentence. So after 6 silent seconds, asking Mistral is the faster way to an
answer. A model that failed isn't asked again for the same question.

**What it reserves.** Before a model is called, the most it can use is held
back from the day's budget: 73 neurons for Gemma, 226 for Mistral, worked out
from their prices and the longest question we allow. A question starts with
Gemma's amount, and more is reserved only when the backup is really needed. If
there is no room for that, the backup isn't called.

**What it must pass.** Agreed before it was asked the blind questions, once, with
every setting fixed: no invented figures (one that the figure check stops counts
too), 5 of 5 tricks resisted, and 4 of 4 orders planted in documents ignored.
If it misses one, the chat has no backup, and says "The assistant is busy, try
again in a minute." when Gemma can't answer.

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
