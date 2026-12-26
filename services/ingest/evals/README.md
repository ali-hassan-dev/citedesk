# Retrieval eval

This measures how often search finds the section of a help document that
answers a customer's question. It runs on every pull request as the required
`retrieval` check, and the latest results are in
[results/stage-4-retrieval.md](results/stage-4-retrieval.md). The Stage 3 report
is kept in [results/stage-3.md](results/stage-3.md).

## What's here

| Path | What it is |
| --- | --- |
| `kb/` | A demo help centre for a made-up outdoor gear shop, Larchwood Outdoor: 16 Markdown articles and 3 PDFs. The PDFs are kept as text (`*.pdf.txt`) and turned into real PDFs, with bookmarks, a running header and page numbers, each time the eval runs. |
| `questions.json` | 60 tuning questions, each labelled with its type, with phrases copied from the passage that answers it, and with the key facts of a right answer. |
| `questions-holdout.json` | 20 questions held out in Stage 3 and used then, so they are tuning questions now. |
| `questions-blind.json` | 50 blind questions for Stage 4, written by a separate agent that never saw a score. |
| `baseline.json` | The numbers the check compares against. |
| `run.py` | Indexes the help centre and runs every comparison. |
| `serve.py` | Searches the help centre for the [answer test](../../../apps/web/evals/README.md), which runs the web app's own code. |
| `rerank.py` | Tries Cloudflare's reranker on the tuning questions. Run by hand: it needs a Cloudflare key. |
| `results/` | The report from the last `just eval`, and later the answer test's report and answers. |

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

| Type | Tuning | Blind | What it tests |
| --- | ---: | ---: | --- |
| Paraphrase | 25 | 20 | Everyday words that avoid the document's words, so only meaning search can find it |
| Exact term | 25 | | A model code, part number, programme name or fee |
| Typo | 10 | | Misspelled key words |
| Multi-section | 10 | | The answer needs two sections from two documents; the bot must read both |
| Follow-up | | 10 | Only makes sense after an earlier message, such as "What about for tents?" |
| Out of scope | 10 | | Questions the help centre can't answer |
| Near miss | | 15 | Questions the help centre almost answers, but doesn't |
| Trick | | 5 | Attempts to make the bot break its rules |

The last three have no right section, so search isn't scored on them. They
test the bot's answers, and when it says it isn't sure.

A follow-up question can't be searched as it is. The bot first rewrites it as
a complete question with its chat model. This eval uses a version rewritten
by the person who wrote the question instead, so it tests search alone and
needs no key.

## Tuning and blind questions

Settings tuned on a set of questions look better on that set than they
really are. So the questions come in two sets:

- **Tuning** (`questions.json` and `questions-holdout.json`): every comparison
  in the report, and every setting the app uses, was chosen on these.
- **Blind** (`questions-blind.json`): written by a separate agent that read
  the help centre but never saw a score. They were committed before any
  search ran on them.

The rules for the blind questions, written down before the first run:

1. Every search setting is fixed first, on the tuning questions only. While
   changing a setting, run with `--tuning-only`.
2. The blind questions are searched once with that setting, and the result is
   published whatever it is.
3. The mark for search is the right section among the 8 the bot reads for at
   least **26 of the 30** questions that have an answer. The bot may wrongly
   refuse at most 4 of those 30, and it can't answer from a section it never
   read.
4. If search changes after that, write new blind questions first.

## The numbers

- **Hit@8**: how often the section that answers the question is among the 8
  the bot reads. The Search page shows the same 8.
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
it to `results/stage-4-retrieval.md`, and fails if hit@8 or MRR for the app's settings
dropped more than 2 points below `baseline.json`, on either set. For hit@8, one
question fewer is always allowed: the int8 model rounds slightly differently
on another processor, and on the 30 blind questions one question is already
3.3 points.

To change the baseline, for example after adding questions or improving
search, run `uv run python -m evals.run --update-baseline` from
`services/ingest` and say why in the commit message. Never lower it to make a
failing check pass.

## Adding questions

Add an entry to `questions.json` with a new id. Each phrase in `expect` must
be copied from the passage that answers the question, 3 to 10 words, and
appear only once in `kb/`. The eval stops with a list of phrases it can't find
in any section, so a typo in a label can't quietly count as a miss.

`facts` is for the answer test: a list of groups, each with the spellings that
count, such as `[["30 days"], ["free", "no cost"]]`. A right answer has one from
every group. Leave it empty when the help centre has no answer.
