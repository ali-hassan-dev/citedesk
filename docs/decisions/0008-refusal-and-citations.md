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
  or report so much use that the demo stops for everyone.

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

### Only our server can save an answer

- `chat_begin` checks every limit, reserves a fixed 50 neurons, saves the
  question and returns a message id.
- `chat_finish` saves the answer and what it really used. It accepts one
  request per message id, signed by the web app with `CHAT_SIGNING_SECRET`
  and at most 5 minutes old. The database checks the signature with the same
  secret from Vault.

A member who calls `chat_finish` by hand is refused. The web app still holds
no Supabase secret key. If an answer breaks off and its use is unknown, the
reserved amount stays counted.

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
| Give the web app the database's secret key to save chats | One leaked key would open every workspace. A signature only allows saving one answer, once. |

## Consequences

- The first words appear when the first sentence is complete, not at the
  first token.
- The figure check can't prove an answer is right. "30 days" passes if the
  source says 30 of something else. The answer test checks key facts too.
- Someone can call `chat_begin` by hand and never finish. Each call then holds
  50 neurons for the day without using any. The limit of 60 questions a day
  caps that at 3,000 per person, so three accounts could stop the demo until
  00:00 UTC. We accept that for a demo: giving reservations back would let
  broken answers go uncounted.
- `CHAT_SIGNING_SECRET` must be the same in Vercel and in Vault. If they
  differ, answers still appear, but they aren't saved.
