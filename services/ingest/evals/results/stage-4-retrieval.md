# Retrieval eval: Stage 4

Written by `just eval` (`services/ingest/evals/run.py`). Do not edit by hand.

- Date: 2026-12-26
- Model: `BAAI/bge-small-en-v1.5@5c38ec7c405ec4b44b94cc5a9bb96e735b38267a:int8` (and `BAAI/bge-small-en-v1.5@5c38ec7c405ec4b44b94cc5a9bb96e735b38267a:fp32` for the comparison)
- Help centre: 19 documents (3 of them PDFs), 126 sections, 112 tokens per section on average, 450 at most
- Tuning questions: 80 (25 paraphrase, 25 exact term, 10 typo, 10 multi-section, 10 without an answer, which search isn't scored on). **Every setting below was chosen on these.** They include the 20 questions held out in Stage 3, which have been used.
- Blind questions: 50 (20 paraphrase, 10 follow-up, 20 without an answer, which search isn't scored on), written by a separate agent that never saw a score. The settings were fixed before these were first searched.
- The app's setting: C: exact terms at weight 0.5, k = 60, 8 sections
- Machine: Intel(R) Core(TM) i7-10810U CPU @ 1.10GHz, Windows, Python 3.14.10

Each cell is **hit@8 / MRR**. Hit@8: how often the section that answers the question is among the 8 the bot reads. MRR (mean reciprocal rank, top 10): 1 when that section comes first, 0.5 when second, and so on. A multi-section question counts as a hit only when the bot reads every section it needs. The tables that compare numbers of sections use that number instead.

## Quality on the blind questions

### The app's search, run once

Follow-up questions are searched with a version rewritten by the person who wrote them, so this table tests search alone. The bot rewrites them with its chat model, which the answer test covers.

| Setting | Paraphrase | Follow-up | All |
|---|---:|---:|---:|
| 5 sections | 80% / 0.53 | 100% / 0.82 | 87% / 0.63 |
| 8 sections (the app) | 90% / 0.53 | 100% / 0.82 | 93% / 0.63 |
| 10 sections | 90% / 0.53 | 100% / 0.82 | 93% / 0.63 |

## Quality on the tuning questions

These are the numbers the settings were tuned on, so they flatter the chosen settings.

### How many sections the bot reads

The same search, cut off at a different place. More sections find more answers, but every one is sent to the chat model, which costs tokens. Tokens are the average for one question.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| 5 sections, about 603 tokens | 76% / 0.63 | 100% / 0.98 | 90% / 0.82 | 90% / 0.60 | 89% / 0.78 |
| 8 sections, about 960 tokens (the app) | 88% / 0.63 | 100% / 0.98 | 90% / 0.82 | 90% / 0.60 | 93% / 0.78 |
| 10 sections, about 1,189 tokens | 92% / 0.63 | 100% / 0.98 | 90% / 0.82 | 90% / 0.60 | 94% / 0.78 |

### Search mode

Meaning search ranks sections by embedding similarity. Keyword search uses Postgres full-text search. The hybrids merge both lists with reciprocal rank fusion (RRF): each list adds weight / (k + rank).

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Keywords only, all words | 40% / 0.20 | 96% / 0.80 | 100% / 0.33 | 60% / 0.42 | 71% / 0.46 |
| Keywords only, exact terms | 0% / 0.00 | 36% / 0.29 | 0% / 0.00 | 0% / 0.00 | 13% / 0.10 |
| Planned: all words, equal weight, k = 60 | 72% / 0.50 | 100% / 0.88 | 90% / 0.51 | 80% / 0.51 | 86% / 0.64 |
| A: all words at weight 0.3, k = 10 | 88% / 0.58 | 100% / 0.94 | 90% / 0.82 | 90% / 0.61 | 93% / 0.75 |
| B: meaning only | 88% / 0.63 | 100% / 0.92 | 90% / 0.82 | 90% / 0.60 | 93% / 0.76 |
| C: exact terms at weight 0.5, k = 60 (the app) | 88% / 0.63 | 100% / 0.98 | 90% / 0.82 | 90% / 0.60 | 93% / 0.78 |

### Model precision

int8 is the model with 8-bit weights, made at build time from the official fp32 file.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Meaning only, fp32 | 88% / 0.62 | 100% / 0.91 | 90% / 0.82 | 90% / 0.60 | 93% / 0.75 |
| Meaning only, int8 | 88% / 0.63 | 100% / 0.92 | 90% / 0.82 | 90% / 0.60 | 93% / 0.76 |
| C: exact terms at weight 0.5, k = 60, fp32 | 88% / 0.62 | 100% / 0.96 | 90% / 0.82 | 90% / 0.60 | 93% / 0.77 |
| C: exact terms at weight 0.5, k = 60 (the app), int8 | 88% / 0.63 | 100% / 0.98 | 90% / 0.82 | 90% / 0.60 | 93% / 0.78 |

### Query instruction

The model card asks for "Represent this sentence for searching relevant passages: " before each question.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Meaning only, without | 84% / 0.63 | 100% / 0.88 | 90% / 0.82 | 90% / 0.58 | 91% / 0.74 |
| Meaning only, with | 88% / 0.63 | 100% / 0.92 | 90% / 0.82 | 90% / 0.60 | 93% / 0.76 |
| C: exact terms at weight 0.5, k = 60, without | 84% / 0.63 | 100% / 0.95 | 90% / 0.82 | 90% / 0.58 | 91% / 0.77 |
| C: exact terms at weight 0.5, k = 60 (the app), with | 88% / 0.63 | 100% / 0.98 | 90% / 0.82 | 90% / 0.60 | 93% / 0.78 |

### Keyword matching

All words (AND) needs every word of the question in a section. Any word (OR) needs one, and ranks sections with more higher. Exact terms only searches codes, part and order numbers and quoted phrases.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Keywords only, AND | 0% / 0.00 | 32% / 0.32 | 0% / 0.00 | 0% / 0.00 | 11% / 0.11 |
| Keywords only, OR | 40% / 0.20 | 96% / 0.80 | 100% / 0.33 | 60% / 0.42 | 71% / 0.46 |
| Keywords only, exact terms | 0% / 0.00 | 36% / 0.29 | 0% / 0.00 | 0% / 0.00 | 13% / 0.10 |

### RRF constant

A smaller k favours the top few of each list.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| C: exact terms at weight 0.5, k = 50 | 88% / 0.63 | 100% / 0.98 | 90% / 0.82 | 90% / 0.60 | 93% / 0.78 |
| C: exact terms at weight 0.5, k = 60 (the app) | 88% / 0.63 | 100% / 0.98 | 90% / 0.82 | 90% / 0.60 | 93% / 0.78 |

### Storage and index

Postgres stores 16-bit floats (halfvec) and searches an HNSW index. The check is exact float32 math.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Meaning only, exact float32 | 88% / 0.63 | 100% / 0.92 | 90% / 0.82 | 90% / 0.60 | 93% / 0.76 |
| Meaning only, halfvec + HNSW (the app) | 88% / 0.63 | 100% / 0.92 | 90% / 0.82 | 90% / 0.60 | 93% / 0.76 |

## Speed

Measured with one CPU thread, one section at a time, as the service runs.

| Measure | Result |
|---|---:|
| CPU per section, int8 (mean / p95) | 53 ms / 94 ms |
| CPU per section, fp32 (mean / p95) | 63 ms / 109 ms |
| CPU to read and split all 19 documents | 125 ms |
| Database space per section, indexes included | about 6.9 KB |
| Embedding a question, int8 (p50 / p95) | 16 ms / 31 ms |
| Search in Postgres, the app's setting (p50 / p95, 390 searches) | 9.7 ms / 14.3 ms |

## Questions the help centre can't answer

The best meaning match for each tuning question of this kind. These numbers set the line below which the bot says it isn't sure without asking the chat model.

For comparison, the best match for the 70 answerable questions was 0.53 at the lowest, 0.70 in the middle and 0.86 at the highest.

| Question | Best meaning match |
|---|---:|
| Do you sell kayaks or paddleboards? | 0.56 |
| How do I apply for a job at one of your stores? | 0.60 |
| What's the best way to treat blisters on a long hike? | 0.59 |
| Do you run guided hikes or navigation courses? | 0.59 |
| Can I bring my dog with me when I visit the shop? | 0.57 |
| Do you stock fishing rods and tackle? | 0.62 |
| Is there a discount for students? | 0.57 |
| What will the weather be like in the hills this weekend? | 0.56 |
| Do you sell climbing harnesses and ropes? | 0.60 |
| Do you sell GPS watches or satellite messengers? | 0.56 |
