# 0008: Refuse twice, cite from our own list, and save only signed answers

- Status: accepted
- Decided in: Stage 4 (December 2026)

## Context

The bot must answer only from a business's own documents, show where each
answer came from, and say "I'm not sure" instead of guessing. Three things
make that hard:

- A model can write a source number that doesn't exist, or a price that is in
  no document.
- Text that streams in word by word is read at once. An answer that is
  replaced by "I'm not sure" a second later has already been believed.
- Chats are saved through database functions that run as the signed-in
  person. Someone could call them by hand, save an answer the bot never gave,
  or use up the day's budget without asking anything, so that the demo stops
  for everyone.

## Decision

### Two checks before an answer

1. **The score.** If the best section's meaning match is below **0.50**, the
   bot refuses without asking the model. A code or part number from the
   question that is found exactly always passes. When the embedding service
   can't be reached, search matches words only and there is no score, so this
   check is skipped.
2. **The model's first line.** The model must start with the sections it
   uses, `SOURCES: 2, 4`, or `SOURCES: none`. Our server reads that line and
   never shows it. "None", a missing line, or only made-up numbers mean "I'm
   not sure", before a single word is on the page.

A follow-up such as "What about for tents?" is first rewritten by the model as
a complete question. The rewritten question is used for the search and for
both checks, and the page shows it as "Searched for: ...".

### Nothing is shown and then taken back

The server holds each sentence until it is complete and has passed. The page
animates it word by word after that.

The figure check looks at every number, price, date and code in the sentence:
each must be in the sections the answer cites. If the first sentence fails,
the bot says "I'm not sure". If a later one fails, the answer stops there and
keeps what passed. An answer cut off by the output limit counts as a failure
in the same way, because the missing part could be the one that matters.

The check was switched on (`CHECK_FIGURES` in `lib/chat/answer.ts`) after its
false alarms were measured. In 214 answers to the tuning questions it raised
**one**: a correct price, from a section the model had read but not named as a
source. That answer stops early instead of showing a price without a source.

### Our code builds the list of sources

The model only gives numbers. The names, headings and pages come from our
database, and numbers that don't exist are dropped. Each answer saves a copy
of its sources' names, headings and pages, because re-indexing replaces the
sections. It never saves their text: a deleted document must not live on
inside old chats.

### Text from documents and customers is data

Sections and questions are wrapped in tags and can't close them. The
instructions say that both are data. Links and pictures the model writes are
never rendered, so a planted document can't make the page load an address.

### Only our server can write chats

Three database functions write chats:

- `chat_begin` checks every limit, reserves enough of the day's budget for the
  model that is about to be called, and saves the question.
- `chat_reserve` raises that amount when the backup model has to step in,
  because it can use three times as much. If the budget has no room, the
  backup isn't called.
- `chat_finish` saves the answer and what it really used, which replaces the
  reservation.

They run as the signed-in person, so each of them only accepts a request that
the web app signed with `CHAT_SIGNING_SECRET`. The database checks the
signature with the same secret from Vault. The web app still holds no Supabase
secret key, and no signature ever reaches the browser. A signature for
`chat_begin`:

- names the person, the workspace, the chat, the question and the amount to
  reserve, so none of them can be changed and a colleague can't use it;
- is valid for 60 seconds;
- works once: it contains the id of the answer, and the database refuses an id
  it has seen, even after the chat was deleted.

The function's name is signed too, so a signature for one can't be used for
another. When a call breaks off and nobody knows what it used, it counts as the
most it could have used.

### Every refusal has a reason

`low_score`, `not_covered` (the model said none), `failed_check`, `budget`,
`too_long` or `model_error`. It is saved with the message. Stage 6 needs it
for the page of unanswered questions.

## Evidence

Best meaning match on 92 questions over the demo help centre: the 80 tuning
questions, and 12 written about something else entirely.

| Refuse below | Has an answer (70) | Shop question without an answer (10) | Something else (12) |
| --- | ---: | ---: | ---: |
| **0.50 (chosen)** | 0 refused | 0 refused | 6 refused |
| 0.55 | 1 | 0 | 9 |
| 0.60 | 3 | 7 | 11 |

The score can't tell a shop question the documents answer from one they
almost answer. So it only stops what is far off, which costs nothing, and the
model's first line decides the rest. How well that works is measured by the
[answer test](../../apps/web/evals/README.md).

## Options considered

| Option | Why not |
| --- | --- |
| A higher score floor | 0.60 refuses 3 of 70 questions that have an answer, and still lets 3 of the 10 it should refuse through. |
| Ask a second model to check each answer | Doubles the cost and the wait, and the checker can be wrong too. |
| Show the text at once and replace it if it fails | The reader has already seen the wrong answer. |
| Give the web app the database's secret key to save chats | One leaked key would open every workspace. The signing secret only allows writing chats, for the person who is signed in. |
| Reserve enough for the backup from the start | Three times as much would be held for every question, for a model that is rarely called. |

## Consequences

- The first words appear when the first sentence is complete, not at the
  first token.
- The figure check can't prove an answer is right. "30 days" passes if the
  source says 30 of something else. The answer test checks key facts too.
- **Known limit: the model sometimes says it doesn't know, and then adds
  something related.** Gemma did that on 2 of the 15 blind questions it should
  have refused, for example: "I have no information about the packed weight for
  the Hollowfell 3. Trail weight for the Hollowfell 3 is 3.6 kg [1]." What it adds
  is in the cited section, so the checks let it through, but the page shows an
  answer and not "I'm not sure". 13 of 15 is the mark we set, and nothing was
  changed after seeing these two.
- Holding budget without asking anything is no longer possible, but real
  questions still use it, and very long documents make them cost more. So one
  person can use 1,000 of the day's 8,000 neurons, all their workspaces
  together, next to the limit of 60 questions. It takes about 8 accounts to
  use up a day. The chat then says so, and nothing is billed.
- That share is only checked when a question starts. Someone near the end of
  it can go over it when the backup steps in, instead of losing an answer
  half-way. The 8,000 for everyone is checked every time.
- `CHAT_SIGNING_SECRET` must be the same in Vercel and in Vault. If it is
  missing or they differ, no question can start, and no neuron is used.
