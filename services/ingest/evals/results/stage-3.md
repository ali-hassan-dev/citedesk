# Retrieval eval: Stage 3

Written by `just eval` (`services/ingest/evals/run.py`). Do not edit by hand.

- Date: 2026-12-21
- Model: `BAAI/bge-small-en-v1.5@5c38ec7c405ec4b44b94cc5a9bb96e735b38267a:int8` (and `BAAI/bge-small-en-v1.5@5c38ec7c405ec4b44b94cc5a9bb96e735b38267a:fp32` for the comparison)
- Help centre: 19 documents (3 of them PDFs), 126 sections, 112 tokens per section on average, 450 at most
- Tuning questions: 60 (15 paraphrase, 15 exact term, 10 typo, 10 multi-section, 10 that the help centre can't answer). **Every setting below was chosen on these.**
- Held-out questions: 20 (10 paraphrase, 10 exact term), written afterwards by a separate agent that never saw a score, and used once to decide between the final candidates.
- The app's setting: C: exact terms at weight 0.5, k = 60
- Machine: Intel(R) Core(TM) i7-10810U CPU @ 1.10GHz, Windows, Python 3.14.10

Each cell is **hit@5 / MRR**. Hit@5: how often the section that answers the question is in the top 5. MRR (mean reciprocal rank, top 10): 1 when that section comes first, 0.5 when second, and so on. A multi-section question counts as a hit only when every section it needs is in the top 5.

## Quality on the held-out questions

### A, B and C, run once

The decision rule, set before these questions were first searched: a hybrid is kept only if its hit@5 and MRR here are both at least those of meaning only (B). C is preferred over A, because A already lost ranking quality on paraphrases in the tuning set.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| A: all words at weight 0.3, k = 10 | 60% / 0.38 | 100% / 0.90 | n/a | n/a | 80% / 0.64 |
| B: meaning only | 60% / 0.38 | 100% / 0.85 | n/a | n/a | 80% / 0.62 |
| C: exact terms at weight 0.5, k = 60 (the app) | 60% / 0.38 | 100% / 1.00 | n/a | n/a | 80% / 0.69 |

## Quality on the tuning questions

These are the numbers the settings were tuned on, so they flatter the chosen settings.

### Search mode

Meaning search ranks sections by embedding similarity. Keyword search uses Postgres full-text search. The hybrids merge both lists with reciprocal rank fusion (RRF): each list adds weight / (k + rank).

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Keywords only, all words | 33% / 0.27 | 100% / 0.82 | 60% / 0.33 | 40% / 0.42 | 60% / 0.48 |
| Keywords only, exact terms | 0% / 0.00 | 13% / 0.06 | 0% / 0.00 | 0% / 0.00 | 4% / 0.02 |
| Planned: all words, equal weight, k = 60 | 67% / 0.59 | 100% / 0.86 | 90% / 0.51 | 80% / 0.51 | 84% / 0.64 |
| A: all words at weight 0.3, k = 10 | 93% / 0.71 | 100% / 0.97 | 90% / 0.82 | 90% / 0.61 | 94% / 0.79 |
| B: meaning only | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |
| C: exact terms at weight 0.5, k = 60 (the app) | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |

### Model precision

int8 is the model with 8-bit weights, made at build time from the official fp32 file.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Meaning only, fp32 | 87% / 0.78 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |
| Meaning only, int8 | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |
| C: exact terms at weight 0.5, k = 60, fp32 | 87% / 0.78 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |
| C: exact terms at weight 0.5, k = 60 (the app), int8 | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |

### Query instruction

The model card asks for "Represent this sentence for searching relevant passages: " before each question.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Meaning only, without | 93% / 0.80 | 100% / 0.95 | 90% / 0.82 | 90% / 0.58 | 94% / 0.80 |
| Meaning only, with | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |
| C: exact terms at weight 0.5, k = 60, without | 93% / 0.80 | 100% / 0.96 | 90% / 0.82 | 90% / 0.58 | 94% / 0.81 |
| C: exact terms at weight 0.5, k = 60 (the app), with | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |

### Keyword matching

All words (AND) needs every word of the question in a section. Any word (OR) needs one, and ranks sections with more higher. Exact terms only searches codes, part and order numbers and quoted phrases.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Keywords only, AND | 0% / 0.00 | 40% / 0.40 | 0% / 0.00 | 0% / 0.00 | 12% / 0.12 |
| Keywords only, OR | 33% / 0.27 | 100% / 0.82 | 60% / 0.33 | 40% / 0.42 | 60% / 0.48 |
| Keywords only, exact terms | 0% / 0.00 | 13% / 0.06 | 0% / 0.00 | 0% / 0.00 | 4% / 0.02 |

### RRF constant

A smaller k favours the top few of each list.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| C: exact terms at weight 0.5, k = 50 | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |
| C: exact terms at weight 0.5, k = 60 (the app) | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |

### Storage and index

Postgres stores 16-bit floats (halfvec) and searches an HNSW index. The check is exact float32 math.

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
|---|---:|---:|---:|---:|---:|
| Meaning only, exact float32 | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |
| Meaning only, halfvec + HNSW (the app) | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |

## Speed

Measured with one CPU thread, one section at a time, as the service runs.

| Measure | Result |
|---|---:|
| CPU per section, int8 (mean / p95) | 50 ms / 94 ms |
| CPU per section, fp32 (mean / p95) | 60 ms / 109 ms |
| CPU to read and split all 19 documents | 141 ms |
| Database space per section, indexes included | about 6.8 KB |
| Embedding a question, int8 (p50 / p95) | 16 ms / 16 ms |
| Search in Postgres, the app's setting (p50 / p95, 240 searches) | 4.5 ms / 5.3 ms |

## Questions the help centre can't answer

The best meaning match for each. Stage 4 decides when the bot says it isn't sure, and these numbers set that line.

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
