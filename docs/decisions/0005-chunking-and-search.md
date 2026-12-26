# 0005: Split documents by structure, search by meaning plus exact terms

- Status: accepted
- Decided in: Stage 3 (December 2026), changed in Stage 4: the bot reads 8
  sections, not 5 (see [the update](#stage-4-update-8-sections-instead-of-5))

## Context

The bot (Stage 4) answers from the sections search gives it, and cites them.
So search has to put the section that answers a question in its top 5, and
each section has to be small enough to cite precisely but big enough to hold
a whole answer. Customers ask in their own words, with typos, and sometimes
with an exact code: an order number, a part number, a product model.

## Decision

### Reading and splitting

- PDFs are read with pypdf (BSD licence), including ones encrypted with an
  empty password. Text is normalized (NFKC), words broken across lines are
  joined, and lines repeated on most pages (running headers, page numbers)
  are dropped. Limits: 300 pages and 1.5 million characters.
- Documents are split by headings first (Markdown headings, PDF bookmarks),
  then by paragraphs, sentences and finally tokens, into sections of at most
  450 tokens. Long passages overlap by about 50 tokens, cut at a sentence.
  Sections under 40 tokens are merged into a neighbour. Each section keeps
  its heading path, which is embedded with it.
- Long documents are indexed in batches of 16 sections. A run that is about
  to hit the time limit saves its place and rings its own doorbell. A new
  index is built next to the live one and replaces it in one step, so search
  never sees a half-built document.

### Searching

One database function, `public.search_chunks`, used by the Search page now,
the bot in Stage 4 and the MCP server in Stage 9:

1. **Meaning:** the 40 nearest sections by cosine distance (pgvector HNSW
   over 16-bit `halfvec`, scanning iteratively so a small workspace next to a
   big one still gets its results).
2. **Exact terms:** only the codes in the question are searched for, exactly:
   words with letters and digits (`LW-204918`, `RB2-PL-03`, `AX-5`), numbers
   of 4 digits or more, codes in capitals (`RMA`) and "quoted phrases". This
   uses Postgres full-text search with the `simple` configuration, so `AX-5`
   is never stemmed or split into common words. A question with no such
   terms is ranked by meaning alone.
3. **Merge:** reciprocal rank fusion with k = 60. Each section scores
   1 / (60 + meaning rank), plus half of 1 / (60 + exact-term rank). The top
   8 are used (5 in Stage 3); callers may ask for at most 20.
4. **Fallback:** if the model can't be reached, the question's ordinary
   words are searched instead (stemmed English, headings weighted above the
   text), and the page says so.

Questions are limited to 500 characters, and each person to 60 searches an
hour.

## How we got here: the eval changed the plan

The approved plan merged meaning search with a search for **all** of the
question's words, at equal weight. The retrieval eval
([results](../../services/ingest/evals/results/stage-3.md)) showed that this
did worse than meaning alone. On the 60 tuning questions:

| Setting | Paraphrase | Exact term | Typo | Multi-section | All |
| --- | ---: | ---: | ---: | ---: | ---: |
| Planned: all words, equal weight, k = 60 | 67% / 0.59 | 100% / 0.86 | 90% / 0.51 | 80% / 0.51 | 84% / 0.64 |
| A: all words at weight 0.3, k = 10 | 93% / 0.71 | 100% / 0.97 | 90% / 0.82 | 90% / 0.61 | 94% / 0.79 |
| B: meaning only | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |
| C: exact terms at weight 0.5, k = 60 | 87% / 0.79 | 100% / 0.97 | 90% / 0.82 | 90% / 0.60 | 92% / 0.81 |

Each cell is hit@5 / MRR. Everyday words such as "order" or "return"
appear in many sections, and Postgres ranking can't tell a rare word from a
common one, so they pulled the wrong sections up. Down-weighting them (A)
gained one question on hit@5 but ranked paraphrases worse (MRR 0.71 vs
0.79), and its gain did not come from the exact-term questions, which scored
the same as meaning alone.

So we built C, which searches only the exact terms, and **chose its settings
on the tuning questions only**. Then 20 held-out questions, 10 with an exact
code and 10 paraphrases, were written by a separate agent that read the help
centre but never saw a score. It also added a spare-parts page, so some codes
are in a document the settings were never tuned on. The rule, written down
before the first held-out search: a hybrid is kept only if its hit@5 and MRR
on the held-out questions are both at least meaning-only's; C is preferred
over A if both pass. One run:

| Setting | Paraphrase | Exact term | All |
| --- | ---: | ---: | ---: |
| A: all words at weight 0.3, k = 10 | 60% / 0.38 | 100% / 0.90 | 80% / 0.64 |
| B: meaning only | 60% / 0.38 | 100% / 0.85 | 80% / 0.62 |
| **C: exact terms at weight 0.5, k = 60 (chosen)** | 60% / 0.38 | 100% / 1.00 | 80% / 0.69 |

C puts the right section first for all 10 code questions. Meaning alone puts
3 of them second, all part numbers on the spare-parts page. C changes
nothing for questions without codes.

To be plain about the limits of this:

- 20 held-out questions is a small set; one question is 5 points of hit@5.
- C's whole gain is in ranking code questions. Its hit@5 ties meaning-only
  on both sets.
- The exact-term rule was narrowed on the tuning set (short numbers such as
  "30" were dropped, since they are in almost every section) after the
  held-out writer had reported which code formats its questions used, though
  before any held-out question was searched.
- 4 of the 10 held-out paraphrases miss the top 5 under every setting. That
  is the weakest spot, and Stage 4 should look at it before tuning the "not
  sure" threshold.

## Options considered

| Option | Why not |
| --- | --- |
| Meaning only (B) | Simplest, and as good on everyday questions, but ranks part and order numbers lower. Customers paste those. |
| All words, equal weight (the plan) | 84% hit@5 vs 92% for meaning alone on the tuning set. |
| All words, down-weighted (A) | Ranked paraphrases worse on the tuning set, and lost to C on the held-out set. |
| A re-ranking model | Another model on every search. Tried in Stage 4 and it didn't help: see the end of this page. |
| Fixed-size chunks | Cut answers in half and lose the heading that says what a passage is about. |

## Consequences

- Search costs one question embedding (about 16 ms of CPU) plus a few
  milliseconds in Postgres.
- Sections carry two full-text columns: stemmed English for the fallback and
  `simple` for exact terms. Each section takes about 6.8 KB of database space,
  indexes included.
- The required `retrieval` check runs the eval on every pull request and
  fails if hit@5 or MRR drops more than 2 points on either question set.
- If search changes again, write new held-out questions first and use them
  once. These ones have now been used.

## Stage 4 update: 8 sections instead of 5

Stage 3 left a weak spot: 4 of the 10 held-out paraphrases missed the top 5.
A bot that never reads the right section can only refuse or be wrong, so
Stage 4 looked at this before building the chat.

The 20 held-out questions had been used, so all 80 questions became tuning
questions. 70 of them have an answer:

| Sections the bot reads | Right section found | Of the 25 paraphrases | Tokens per question |
| --- | ---: | ---: | ---: |
| 5 (Stage 3) | 62 of 70 (89%) | 19 | about 600 |
| **8 (chosen)** | **65 of 70 (93%)** | **22** | about 960 |
| 10 | 66 of 70 (94%) | 23 | about 1,190 |

Reading 8 is the simplest change that helps. It changes no ranking, only how
far down the bot reads, and costs about 360 more tokens a question. Going to
10 finds one more answer for another 230 tokens. Of the other four, one is
at rank 11 and three aren't in the top 20 at all, so reading further down
wouldn't help much.

The Search page shows the same 8, so it still shows what the bot reads.

**A reranker didn't help.** A reranker reads the question and a section
together, which is slower but more careful than comparing two embeddings. We
let Cloudflare's `bge-reranker-base` reorder the top 20 on the same 70
questions. The rule, set before the run: keep it only if it finds at least 2
more right sections among the 8.

| Sections the bot reads | Search order (hit / MRR) | Reranked (hit / MRR) |
| --- | ---: | ---: |
| 5 | 62 of 70 / 0.78 | 61 of 70 / 0.74 |
| **8** | **65 of 70 / 0.78** | 65 of 70 / 0.74 |
| 10 | 66 of 70 / 0.78 | 66 of 70 / 0.74 |

It found no more sections and put the right one lower on average, mostly for
codes and typos. It would also add a network call and about 0.7 neurons to
every question. So search stays as it is, and the embedding order decides.

**The blind result.** A separate agent, which never saw a score, wrote new
questions, 30 of them with an answer. With every setting fixed, they were
searched for the first time on 26 December 2026. The mark set beforehand was
26 of 30.

| Sections the bot reads | Paraphrase (20) | Follow-up (10) | All (30) |
| --- | ---: | ---: | ---: |
| 5 | 16 | 10 | 26 |
| **8 (the app)** | **18** | **10** | **28** |
| 10 | 18 | 10 | 28 |

On GitHub's machines the same run finds 27, not 28. One paraphrase has its
section in 8th place by a margin of 0.0004, and the int8 model rounds slightly
differently on another processor. So read the result as 27 or 28. The check
in CI allows one question fewer than the baseline for this reason.

The misses are paraphrases, still the weakest kind. Follow-up questions were
searched in a version completed by hand, so this measures search alone. If
search changes again, write new blind questions first: these are used.
