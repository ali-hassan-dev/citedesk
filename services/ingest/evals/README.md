# Retrieval eval

This measures how often search finds the section of a help document that
answers a customer's question. It runs on every pull request as the required
`retrieval` check, and the latest results are in
[results/stage-3.md](results/stage-3.md).

## What's here

| Path | What it is |
| --- | --- |
| `kb/` | A demo help centre for a made-up outdoor gear shop, Larchwood Outdoor: 16 Markdown articles and 3 PDFs. The PDFs are kept as text (`*.pdf.txt`) and turned into real PDFs, with bookmarks, a running header and page numbers, each time the eval runs. |
| `questions.json` | 60 tuning questions, each labelled with its type and with phrases copied from the passage that answers it. The search settings were chosen on these. |
| `questions-holdout.json` | 20 held-out questions: 10 with an exact code, part or order number and 10 paraphrases. |
| `baseline.json` | The numbers the check compares against. |
| `run.py` | Indexes the help centre and runs every comparison. |
| `results/` | The report from the last `just eval`. |

## How a run works

1. Every document goes through the service's own code: the same reader,
   the same splitting into sections, the same model, one section at a time.
2. The sections are stored in a throwaway workspace in your local Postgres,
   once for each model precision (int8 and fp32).
3. Each question is searched with `private.search_chunks_core`, the function
   behind the app's search, with one setting changed at a time.
4. Everything runs in one transaction that is rolled back at the end, so the
   database is left exactly as it was.

A result is relevant when it contains one of the question's phrases. Phrases
are matched ignoring case and spacing, so the labels don't depend on where
the sections happen to be cut.

## Question types

| Type | Count | What it tests |
| --- | ---: | --- |
| Paraphrase | 15 | Everyday words that avoid the document's words, so only meaning search can find it |
| Exact term | 15 | A model code, programme name or fee, where keyword search shines |
| Typo | 10 | Misspelled key words |
| Multi-section | 10 | The answer needs two sections from two documents; both must be in the top 5 |
| Out of scope | 10 | Questions the help centre can't answer. They aren't scored; the report lists their best meaning match, which Stage 4 uses to decide when the bot says it isn't sure. |

## Tuning and held-out questions

Settings tuned on a set of questions look better on that set than they
really are. So the questions come in two sets:

- **Tuning** (`questions.json`): every comparison in the report, and every
  setting the app uses, was chosen on these.
- **Held-out** (`questions-holdout.json`): written afterwards by a separate
  agent that read the help centre but never saw a score. It also wrote
  `kb/spare-parts.md`, so some exact-term questions hit a document the
  settings were never tuned on. These questions were used once, to choose
  between the last candidates with a rule written down before the run.

The report shows the two sets separately. Don't tune on the held-out
questions: if search changes again, write new held-out questions first and
use them once.

## The numbers

- **Hit@5**: how often the section that answers the question is in the top 5
  (the app shows 5).
- **MRR** (mean reciprocal rank, top 10): 1 when that section comes first,
  0.5 when second, 0.33 when third, and so on. For a multi-section question,
  the average over the sections it needs.

## Running it

Start the local database (`just dev`, or `pnpm exec supabase start`), then:

```sh
just eval
```

That fetches the fp32 model next to the int8 one if it isn't there yet
(about 130 MB, checked against its pinned SHA-256), prints the report, writes
it to `results/stage-3.md`, and fails if hit@5 or MRR for the app's settings
dropped more than 2 points below `baseline.json`, on either set.

To change the baseline, for example after adding questions or improving
search, run `uv run python -m evals.run --update-baseline` from
`services/ingest` and say why in the commit message. Never lower it to make a
failing check pass.

## Adding questions

Add an entry to `questions.json` with a new id. Each phrase in `expect` must
be copied from the passage that answers the question, 3 to 10 words, and
appear only once in `kb/`. The eval stops with a list of phrases it can't find
in any section, so a typo in a label can't quietly count as a miss.
