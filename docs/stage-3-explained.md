# Stage 3 explained: reading, understanding and searching documents

This is a plain-words tour of everything Stage 3 added to CiteDesk: the
design, the AI model, embeddings, tokens, the database, the code, the
settings, and how it all works together. It's written for someone who has
never built anything like this before.

It follows on from [stage-2-explained.md](stage-2-explained.md). Words from
that guide (job, doorbell, sweep, lease) are used here without explaining
them again in full.

> **Changed in Stage 4:** this guide says that documents never go to another AI
> company. That still holds for indexing and searching. The chat, added later,
> sends the question and the few matching sections to Cloudflare. See
> [stage-4-explained.md](stage-4-explained.md).

**Where to find things:**

| Sections | What they cover |
|---|---|
| 0 and 1 | Is it done, and what is it? |
| 2 | AI, models, tokens and embeddings, from zero |
| 3 to 5 | The design, and the journey of a document and of a question |
| 6 to 9 | The model, splitting, scoring, and web pages, in detail |
| 10 | The main decisions, and why |
| 11 and 12 | The database, limits and messages |
| 13 and 14 | The website code and the Python code |
| 15 and 16 | How good, how fast, and what it costs |
| 17 to 22 | Safety, tests, automation, settings, running it, what you set up |
| 23 to 25 | Problems we fixed, pull requests, and what's next |

---

## 0. Is Stage 3 complete?

**Yes.** Everything is merged into `main` and running live:

- Documents are read, split into sections and searchable on
  `https://citedesk-ai.vercel.app`.
- A web page can be imported by its address.
- The Search page finds the right sections by meaning.
- All 7 required checks passed on `main` after the last merge.
- All 4 database changes (migrations) are applied to the live database.

On the live site, small help articles became Ready in 0.7 to 0.8 seconds. A
page from the Python documentation (6 sections) took 1.7 seconds. A private
address was refused, as it should be. Three test questions each had the right
section in first place.

---

## 1. The big picture

After Stage 2, CiteDesk could store a business's documents, but it had no idea
what was written in them. A Ready file was just a file.

**Stage 3 makes CiteDesk read the documents and find things in them.** It:

1. reads the text out of each file or web page;
2. cuts the text into small pieces, called **sections**;
3. turns each section into numbers that capture its **meaning**;
4. finds the sections that best match a question.

**Stage 3 does not write answers yet.** You type a question and get back the
5 best sections from your documents. In Stage 4, a chat model will read those
sections, write an answer from them, and show where the answer came from.

### Think of it as a library

- Stage 2 built the shelves and the front desk where books are handed in.
- Stage 3 is the librarian. They read every book, write a card for each
  passage, and file the cards by *what the passage is about*. Ask a question,
  and they hand you the 5 best cards.
- Stage 4 will be the person who reads those 5 cards and answers you.

### Explaining it to a client in one minute

> "You upload your help documents. We split them into short passages and turn
> each passage into numbers that describe its meaning. When a customer asks
> something, we turn the question into the same kind of numbers and find the
> passages closest to it. So 'when do I get my money back' finds your refund
> policy, even if the words are different. The AI that does this runs inside
> our own service, so your documents never go to another AI company."

### Key words

- **Section** (also called a **chunk**): one piece of a document, small enough
  to point at. "Returns and Refunds > Refunds" is a section.
- **Index:** everything prepared in advance so that searching is fast, like
  the index at the back of a book. **Indexing** is the work of making it.
- **Embedding:** a list of numbers that captures what a text means.
- **Token:** a small piece of text, often a word or part of a word. It's the
  unit AI models read in.
- **Model:** a file full of learned numbers that turns one thing into another.
  Ours turns text into an embedding.
- **Indexing run:** one attempt at building all the sections of one document.
- **Hybrid search:** two kinds of search combined. Ours combines meaning with
  exact codes.
- **Eval:** a test that measures *how good* something is, with a score, and
  not just whether it works.

---

## 2. AI, models, tokens and embeddings, from zero

### What "AI model" means here

An AI model is a file of numbers that were learned from a huge amount of text.
You put something in, it does a lot of multiplying and adding, and something
comes out. There are two kinds you need to know:

| Kind | What goes in | What comes out | In CiteDesk |
|---|---|---|---|
| **Embedding model** | Text | A list of numbers (its meaning) | **Stage 3**, this one |
| **Chat model** (LLM) | Text | New text | Stage 4, later |

So the AI in Stage 3 **can't write or chat**. It can't make anything up
either, because it never produces a sentence. Search only ever shows text that
is really in your documents.

We didn't train the model. It was trained and published by BAAI (the Beijing
Academy of Artificial Intelligence), and we use it as it is. Your documents
are never used to train anything.

### Tokens

A model doesn't read letters or whole words. It reads **tokens**. A small
program called the **tokenizer** cuts the text up, using a fixed list of
30,522 pieces. Common words are one token. Rare words are built from several.

This is real output from our tokenizer:

| Text | Tokens |
|---|---|
| How long do refunds take? | `[CLS]` `how` `long` `do` `ref` `##unds` `take` `?` `[SEP]` (9) |
| Is my tent waterproof? | `[CLS]` `is` `my` `tent` `water` `##proof` `?` `[SEP]` (8) |
| Return RB2-PL-03 within 30 days | `[CLS]` `return` `rb` `##2` `-` `pl` `-` `03` `within` `30` `days` `[SEP]` (12) |

Three things to notice:

- `##` means "stuck to the piece before it". "refunds" isn't in the list, so
  it becomes `ref` + `##unds`.
- `[CLS]` and `[SEP]` are markers the tokenizer adds at the start and the end.
  They count as tokens too.
- The part number falls apart into 6 pieces. That's one reason why meaning
  search alone is weak at codes, and why we added exact matching (section 8).

**How many tokens is my text?** For normal English, a bit more than the number
of words. The "Refunds" section of our demo help centre has 102 words, and the
model reads 129 tokens for it, heading and markers included.

**Why tokens matter in Stage 3:** this model reads **at most 512 tokens** at a
time, and anything after that is silently ignored. That's why we cut documents
into sections of at most 450 tokens.

**Do tokens cost money here?** No. Paid AI services charge per token. We run
the model ourselves, so there's no bill per token. What we use up is
**computer time (CPU)**, and that is what we count and limit (section 16).

### Embeddings

The model turns a text into **384 numbers**. For "How long do refunds take?",
the real list starts like this:

```
[-0.0569, -0.0205, 0.0137, 0.0237, 0.0131, -0.0566, ... 378 more]
```

No single number means anything by itself. Together they are like a position
on a map, only a map with 384 directions and not 2. **Texts with a similar
meaning end up close together.**

### Similarity: how close is close?

To compare two texts, we compare their two lists of numbers. The result is
called **cosine similarity**. A higher number means closer in meaning, and 1
means the same.

These are real scores from our model for the question
**"How long do refunds take?"**:

| Sentence | Similarity |
|---|---:|
| Refunds are sent to your original payment method. | 0.74 |
| Your money is back on your card within 5 working days after we receive the parcel. | 0.72 |
| We deliver to 30 countries. International parcels take 7 to 14 days. | 0.58 |
| Our shops are open from 9 to 5, Monday to Saturday. | 0.43 |
| Pitch your tent on flat ground, away from trees. | 0.34 |

Look at the second row. It has **not one word in common** with the question,
and it still scores 0.72. An ordinary word search would miss it completely.
That is the whole point of embeddings.

The table also shows two honest limits:

- The sentence that really answers the question came **second**, very close
  behind the first. That's why we return the top 5 and not just one.
- Even an unrelated sentence scores 0.34, not 0. So the scores are good for
  *putting results in order*. They aren't a percentage, and "0.6" doesn't mean
  "60% sure".

---

## 3. Architecture: the pieces and how they talk

```
 ADDING A DOCUMENT                              ASKING A QUESTION

 Your browser                                   Your browser
   |  a file, or a web address                    |  "How long do refunds take?"
   v                                              v
 Website (Next.js on Vercel)                    Website (Next.js on Vercel)
   |  saves a job, rings the doorbell             |  signed request: "embed this"
   v                                              v
 Ingest service (Python on Vercel)              Ingest service (Python on Vercel)
   |  1. get the file from Storage,               |  the same model turns the
   |     or fetch the web page safely             |  question into 384 numbers
   |  2. read and clean the text                  v
   |  3. split it into sections                 Website
   |  4. embed each section                       |  calls search_chunks()
   |     (the AI model runs HERE)                 v
   v                                            Database (Postgres)
 Database (Postgres)                              |  meaning search  +  exact codes
   |  sections + embeddings saved                 |  merged into one list
   |  switched live in one step                   v
   v                                            Top 5 sections, with highlights
 "Ready", live on every open page               and scores
```

| Part | What Stage 3 added to it | Where it runs |
|---|---|---|
| Website | The Search page, web page import, live progress, section counts, Re-index | Vercel project `citedesk-ai` |
| Ingest service | Reading, splitting, embedding, fetching web pages, embedding questions | Vercel project `citedesk-ingest` |
| AI model | `bge-small-en-v1.5`, a 33 MB file shipped inside the ingest service | Same place |
| Database | Sections, embeddings, two kinds of search, new limits | Supabase (Postgres with the `pgvector` extension) |
| Quality check | A demo help centre and 80 test questions | GitHub Actions, on every change |

**No new service, no new account and no new API key.** Everything new runs
inside what Stage 2 already had.

**Why does the question go through the ingest service?** The question and the
sections must be turned into numbers by the *same* model, or comparing them
means nothing. The model lives in the ingest service, so questions go there
too.

---

## 4. The journey of one document

1. **You add it.** A file goes the same way as in Stage 2. For a web page, you
   paste its address and press **Import page**. The database checks your role
   and every limit, then creates a job.
2. **The doorbell rings**, and the service locks the job for 5 minutes, as
   before.
3. **The service gets the content.** A file comes from Storage. A web page is
   fetched from the internet with strict safety rules (section 9).
4. **It reads the text.** How depends on the type:

   | Type | How it's read | Where headings come from |
   |---|---|---|
   | PDF | Page by page, with `pypdf`. Each section remembers its page numbers. | The PDF's bookmarks |
   | Markdown | With `markdown-it-py`. Lists, tables and code blocks are kept readable. | The `#` headings |
   | Text | Split at blank lines | None |
   | Web page | With `selectolax`, main part only, no menus or footers | `h1` to `h6` |

5. **It cleans the text.** Words cut in two at the end of a line are joined
   again ("ship-" and "ping" become "shipping"), extra spaces go, and lines
   that repeat on most pages of a PDF (running headers, page numbers) are
   removed.
6. **It splits the text into sections** (section 7).
7. **The database opens an "indexing run".** In one step it checks: is this a
   copy of a document you already have? Is there room for this many sections?
   Then all sections are saved, **with their embeddings still empty**.
8. **The model embeds the sections**, 16 at a time. After each 16, the result
   is saved and your screen shows "Indexing: 32 of 126 sections".
9. **If it takes long, it continues in a new request.** Vercel stops our
   requests at 60 seconds. So after 40 seconds the service stops, puts the job
   back, and the database rings the doorbell at once for the next part.
   Nothing that was saved is done twice.
10. **It goes live in one step.** When every section has its embedding, the
    document switches to the new run and the old sections are deleted, all in
    one database transaction. Search never sees a half-finished document.
11. **Your screen says Ready**, for example "6 sections · indexed in 0.6 s".

**What if something breaks halfway?** The lock runs out after 5 minutes, the
once-a-minute sweep picks the job up, and it carries on from the last saved
batch.

![A long document going from Uploading to Indexing with live progress, then Ready](screenshots/stage-3-indexing.gif)

### Re-index

Every Ready document has a **Re-index** button for owners and admins. It
builds the sections again:

- for a **web page**, it downloads the page again, so changes come in;
- for a **file**, it's useful after we change the model or the way we split.

The old sections stay searchable until the new ones are complete.

---

## 5. The journey of one question

1. **You type a question** on the Search page, up to 500 characters. Everyone
   in the workspace can search, agents too.
2. **The website checks you're a member** (`requireMembership`).
3. **The question becomes 384 numbers.** The website sends it to
   `POST /v1/embed` on the ingest service, signed like every other request.
   The question is never written to a log.
4. **The database searches.** `search_chunks` checks that you're a member
   again, counts the search against your 60 an hour, then:
   - finds the 40 sections closest in **meaning**;
   - finds up to 40 sections containing any **exact code** in your question;
   - merges the two lists and returns the best 5.
5. **You see 5 results**, each with its document name, heading, page numbers
   (for PDFs), a short extract with the matched words highlighted, and its
   scores.

**If the model can't be reached** within 10 seconds, search still works. It
falls back to matching the question's words, and the page says so: "Meaning
search is unavailable right now, so these results match keywords only."

![The Search page: a question with a part number, and the top 5 sections with highlighted words and scores](screenshots/stage-3-search.jpg)

---

## 6. The AI model in detail

### Which model

| | |
|---|---|
| Name | `BAAI/bge-small-en-v1.5` |
| Made by | BAAI. Free to use, MIT licence. |
| Size | About 33 million learned numbers ("parameters") |
| Language | English only |
| Reads | At most 512 tokens at a time |
| Produces | 384 numbers per text |
| Runs on | A normal processor (CPU). No graphics card needed. |
| Runs in | Our own ingest service, using **ONNX Runtime** |

**ONNX** is a standard file format for AI models, and **ONNX Runtime** is the
free program that runs such files. Think of a video file and a video player.

### Why this one

It had to be free with no credit card, small enough for a free Vercel
function, and good enough on real questions. And it had to run *inside our own
service*, so documents never go to another company. The alternatives are in
[decision 0004](decisions/0004-embedding-model.md).

### Making it smaller: int8

The original model stores each number with 32 bits. That version is called
**fp32**, and it's 127 MB. We make a copy that stores the numbers with 8 bits,
called **int8**, which is 33 MB. This is called **quantization**. It's like
saving a photo as a smaller JPEG: a tiny bit less exact, and much lighter.

Did we lose quality? We measured it:

| | fp32 | int8 (what we run) |
|---|---:|---:|
| File size | 127 MB | 33 MB |
| Search score (hit@5 / MRR, explained in section 15) | 92% / 0.81 | 92% / 0.81 |
| CPU per section on a laptop | 60 ms | 50 ms |

Same score, a quarter of the size, and faster.

### How it gets into the service

The model is **not stored in git**. Each time the service is built, the
command `python -m ingest.model_files`:

1. downloads the tokenizer and the original model from Hugging Face (a site
   that hosts AI models), always the exact same version, `5c38ec7`;
2. if Hugging Face is down, uses our own copy on this repository's GitHub
   Releases page;
3. checks each file's **SHA-256 fingerprint**, so a changed or damaged file is
   refused;
4. makes the int8 copy and checks its fingerprint too;
5. deletes the big original.

### Three rules we follow when using it

- **Questions get a short instruction in front:** "Represent this sentence for
  searching relevant passages: ". The model's makers recommend it. Sections
  don't get it.
- **One text at a time.** Handling several together made each result depend
  slightly on its neighbours. One at a time was also fastest.
- **Every run remembers its model.** Search only compares a question with
  sections made by the same model and version. If we change the model one day,
  old and new numbers can never be mixed by accident. Documents would need one
  Re-index.

---

## 7. Splitting a document into sections

Why not embed a whole document at once? The model can't read more than 512
tokens. And one embedding for a whole handbook would be a blur of everything
in it. Small sections give precise results, and something exact to cite.

Why not very small, one sentence each? Then a sentence like "The label costs
$6.50" loses what it's about.

### The rules

| Rule | Value | Why |
|---|---|---|
| Largest section | 450 tokens | Leaves room below the model's 512 |
| Overlap | About 50 tokens | The end of one section is repeated at the start of the next, so an answer on the border isn't cut in half |
| Smallest section | 40 tokens | A heading with one short line is merged into a neighbour |

Where it cuts, best place first: at **headings**, then **paragraphs**, then
**sentences**, and only in the middle of a sentence when that one sentence is
too long on its own.

### The heading goes along

Each section keeps its **heading path**, such as "Returns and Refunds >
Refunds". The model reads it together with the text. A paragraph that says
"within 5 business days" means much more when "Refunds" is written above it.

### A real example

`returns.md` in our demo help centre has 459 words. It becomes 6 sections.
Here is how each one scores for "How long do refunds take?":

| Section | Tokens | Similarity |
|---|---:|---:|
| Returns and Refunds | 51 | 0.71 |
| Returns and Refunds > Return window | 68 | 0.80 |
| Returns and Refunds > Condition rules | 138 | 0.59 |
| Returns and Refunds > How to send a return | 122 | 0.67 |
| **Returns and Refunds > Refunds** | 129 | **0.85** |
| Returns and Refunds > Partial and late returns | 60 | 0.73 |

The highest score goes to the section that says "Refunds are processed within
5 business days". That's the right answer.

---

## 8. How search puts the results in order

### Search 1: meaning

The database compares the question's 384 numbers with the sections' numbers
and takes the 40 closest.

Comparing with every section one by one would get slower as the data grows. So
we use an **HNSW index**: a kind of road map between the sections. The
database starts somewhere, keeps moving to a closer neighbour, and gets there
without visiting everything. In our tests it gave the same scores as comparing
with every section.

### Search 2: exact codes

Meaning search is weak at codes. We asked the model to compare "I need part
RB2-PL-03 for my tent" with the same sentence about `RB2-FP-01`, a different
part. It scored them 0.93, almost the same. So we also pull out the **exact
terms** in a question and look for those:

| Counts as an exact term | Example |
|---|---|
| A word with letters and digits | `RB2-PL-03`, `UL1` |
| A number of 4 digits or more | `204918` |
| A code in capitals | `RMA`, `XL` |
| Words in quotes | `"Trail Points"` |

Short numbers such as 30 don't count, because they're in almost every section.
A question without any exact term is ranked by meaning alone.

### Merging the two lists

The two searches use different scales, so adding their scores would be like
adding kilos to metres. We use the **positions** in the two lists. The method
is called **Reciprocal Rank Fusion (RRF)**:

```
combined = 1 / (60 + position in the meaning list)
         + half of 1 / (60 + position in the exact list)
```

**A real example,** from the screenshot in section 5. The question was "I need
part RB2-PL-03 for my tent. What is it and what does it cost?"

| Section | Meaning list | Exact list | Combined |
|---|---|---|---:|
| Tent poles (the right one) | 2nd: 1/62 = 0.0161 | 1st: half of 1/61 = 0.0082 | **0.0243** |
| Pegs, footprints and repair kits | 1st: 1/61 = 0.0164 | not in it | 0.0164 |

By meaning alone, the wrong section would have been first. The exact part
number lifts the right one to the top.

### What the scores on the page mean

| Label | Meaning |
|---|---|
| Meaning match | Cosine similarity. Higher is closer. |
| Keyword match | How strongly the exact terms match, between 0 and 1. "none" when the section doesn't have them. |
| Combined | The number that decides the order. Always small, because it's made of fractions like 1/61. |

The yellow highlights are only there to help you read. They mark ordinary
words from your question too, but those words don't change the order.

---

## 9. Importing a web page, safely

You paste one address and CiteDesk adds that one page. It never follows links,
so it won't copy a whole website.

### Why this is dangerous without care

It means **our server opens an address that a stranger typed**. A bad person
could type an address that only our server can reach. The famous one is
`http://169.254.169.254/`, where cloud servers keep their own secrets. This
trick is called **SSRF** (server-side request forgery).

### What the service does about it

1. Only `http` and `https`, only the normal ports (80 and 443), and no user
   name or password in the address.
2. It looks up which computer the name points to. If **any** of the answers
   isn't on the public internet, it refuses.
3. It connects to **exactly the computer it just checked**. Otherwise a
   hostile site could answer "public" at the check and "private" a moment
   later. That trick is called DNS rebinding.
4. A redirect goes through all the same checks again, at most 3 times.
5. At most 10 seconds and 2 MB, and only real web pages (`text/html`).
6. The address is never written to a log, because links can contain private
   tokens.

The website's first check on the address is only there to answer typing
mistakes quickly. The check that protects us is the one in the service.

### Reading the page

- The page's HTML is first **rebuilt in a simple form**. We found that a page
  smaller than 2 MB could keep the HTML reader busy for over a minute. After
  the rebuild it can't.
- Only the main part is read. Menus, footers, forms and scripts are left out.
- The page's title becomes the document's name, cut at 80 characters.

### Keeping it up to date

A page is a copy from the moment you imported it. **Re-index** fetches it
again. If that fails, the page stays Ready with its **last good version**, and
the list says why the refresh failed. We never keep knocking on someone's site
by ourselves: a person has to press the button.

**What can't be imported:** pages that need a sign-in, and pages whose text
only appears after their scripts run. For those, save the page as a PDF and
upload that. The full reasoning is in
[decision 0006](decisions/0006-web-page-import.md).

![The live document list: an imported page is Ready, and a private address was refused](screenshots/stage-3-web-pages.jpg)

---

## 10. The main decisions, and why

### Run the AI model ourselves

We could have sent every document to an AI company's embedding service. That
would add an account, a key and possibly a bill, and customers' documents
would leave our system. Running a small model ourselves costs $0 and keeps the
documents inside. The price we pay: English only, and we have to watch our CPU
use. ([Decision 0004](decisions/0004-embedding-model.md))

### Keep embeddings in the normal database

There are special "vector databases" for embeddings. We use **pgvector**, an
extension of the Postgres database we already have. So the sections sit next
to their documents, are protected by the same security rules, and are deleted
together with them. And there's one less service to pay for and look after.

### Let a test decide how search works

The approved plan was to combine meaning search with a search for *all* the
words in the question, equally. It sounds sensible. Then we measured it, and
it was **worse** than meaning search alone: 84% against 92%. Everyday words
like "order" and "return" are in many sections, and they pulled the wrong ones
up.

So we changed the design: only exact codes are matched, at half weight. You
asked for proof before locking it in, so we wrote 20 new questions the design
had never seen and fixed the rule for choosing *before* running them. The new
design won. ([Decision 0005](decisions/0005-chunking-and-search.md))

### Build the new index next to the old one

While a document is indexed again, the old sections keep working. The switch
happens in one step at the end. The alternative, deleting first and then
rebuilding, would leave moments when your bot knows nothing.

### Work in small saved batches

A free Vercel function shouldn't run for long, and it can be cut off. By
saving every 16 sections and continuing in a new request, a long document
can't fail just because it's long.

### Put our own limits in front of the free plans' limits

If the Vercel account uses more than its free 4 hours of CPU in 30 days, the
whole site is paused. So we stop *new indexing* at 2 hours. Search and the
rest of the site keep working. The rule for the whole project is: every
service on a free plan, no credit card, and no free limit may ever take the
demo down.

---

## 11. The database

Stage 3 added four migration files in `supabase/migrations/`:

| File | What it adds |
|---|---|
| `20261221090000_document_sections.sql` | Sections, indexing runs, embeddings, limits, Re-index, and the functions that build an index |
| `20261221090100_search.sql` | Search: meaning, exact terms, merging, and the hourly limit |
| `20261222170000_web_pages.sql` | Web pages as documents, and "keep the last good version" |
| `20261224090000_indexing_budget_30_days.sql` | Counts the CPU budget over the last 30 days, no longer per calendar month |

The first one also switches on the `vector` extension (pgvector), which
teaches Postgres to store and compare embeddings.

### How the tables fit together

```
workspaces
   └── documents                 one file or web page
          ├── ingestion_jobs     the to-do list (Stage 2)
          └── indexing_runs      one attempt at building its sections
                 └── document_chunks      the sections, with their embeddings
```

### New table: `document_chunks` (the sections)

| Column | Meaning |
|---|---|
| `id` | The section's number |
| `workspace_id`, `document_id`, `run_id` | Which workspace, document and run it belongs to |
| `ordinal` | Its place in the document, starting at 0 |
| `heading` | The heading path, for example "Shipping > International" |
| `content` | The text itself |
| `page_start`, `page_end` | The pages it came from (PDFs only) |
| `token_count` | How many tokens the model reads for it |
| `embedding` | The 384 numbers. Empty until the model has done its work. |
| `fts` | A word index in English, where "shipping" and "ships" count as the same word. Used when the model can't be reached. |
| `fts_exact` | A second word index that keeps words and codes as they are. Used for exact terms. |

The embedding's type is `halfvec(384)`: each number takes 2 bytes and not 4,
which halves the space. In our tests this cost no quality. A section takes
about 6.8 KB in total, indexes included.

### New table: `indexing_runs`

One row per attempt to build a document's sections. Users never see it.

| Column | Meaning |
|---|---|
| `workspace_id`, `document_id`, `job_id` | What it belongs to |
| `embedding_model` | Exactly which model made it: name, version and int8 |
| `status` | `building`, then `active` once it's live |
| `section_count`, `sections_embedded` | How many sections, and how many are done |
| `page_count` | Pages in the PDF |
| `cpu_ms` | Computer time it used |
| `content_sha256`, `document_name` | A web page's fingerprint and title, which can change on every visit |
| `started_at`, `finished_at` | When |

### New columns on `documents`

| Column | Meaning |
|---|---|
| `active_run_id` | Which run search uses. **This is the switch** that makes a new index go live in one step. |
| `indexed_model` | Which model made the live version |
| `section_count`, `indexed_at`, `index_duration_ms` | For "6 sections · indexed in 0.6 s" |
| `index_progress_done`, `index_progress_total` | For "Indexing: 32 of 126 sections" |
| `source_url` | The address of a web page. Empty for files. |
| `refresh_error_code` | Why the last refresh of a web page failed |

A web page has the extension `html`, no size, and nothing in Storage. The same
page can be in a workspace only once.

### New private tables

| Table | Meaning |
|---|---|
| `private.search_events` | One row per search, for the "60 an hour" limit. Cleared after a day. It holds who and when, **never the question**. |
| `private.indexing_cpu_days` | CPU time used for indexing, one row per day |

### Functions the website calls

| Function | What it does |
|---|---|
| `search_chunks` | **New.** The search. Stage 4's chat and Stage 9's MCP server will use the same one. |
| `import_web_page` | **New.** Checks the role and limits, then adds a page and its first job |
| `reindex_document` | **New.** Queues a Ready document to be built again |
| `start_document_upload` | Now also checks room for sections and the CPU budget |
| `retry_document` | Now also works for a web page after any failure |
| `document_usage` | Now also returns sections used and allowed |

`search_chunks` runs with *your* rights, so the database's security rules
decide which sections you can see. It also checks membership itself.

### Functions only the ingest service may call

In the order they're used:

| Function | What it does |
|---|---|
| `ingest_indexing_state` | "Is there an unfinished run to continue?" |
| `ingest_source_url` | Gives the address of the web page to fetch |
| `ingest_begin_indexing` | Checks for a duplicate and for room, then opens a run |
| `ingest_add_sections` | Saves sections, 100 at a time, embeddings empty |
| `ingest_pending_sections` | Hands out the next sections that need an embedding |
| `ingest_save_embeddings` | Saves 16 embeddings and updates the progress |
| `ingest_continue_later` | Puts the job back, so a new request carries on |
| `ingest_finish_indexing` | Switches the document to the new run and deletes the old one |
| `ingest_record_cpu` | Adds the CPU time that was really used |

`ingest_fail_job` and `ingest_housekeeping` from Stage 2 were extended.
`ingest_complete_job` was removed: a document now only becomes Ready through
`ingest_finish_indexing`, which refuses if any section is missing.

Every step of a job must show its **lease id**, except recording the CPU time.
So an old, slow attempt can't overwrite the work of a newer one.

### New automatic helper (trigger)

`ingestion_jobs_ring_when_continued`: when a long job is put back to continue,
the database itself rings the service's doorbell, at once.

### Security rules (RLS)

- `document_chunks`: members of the workspace can read. Nobody can change
  anything directly.
- `indexing_runs` and both private tables: no access for users at all.

---

## 12. Limits, statuses and messages

### Limits on the free plan

| Limit | Value |
|---|---|
| Sections per workspace | 2,000 |
| Sections per document | 800 |
| Sections in the whole demo | 40,000, then new uploads stop |
| Searches per person per hour | 60 |
| Length of a question | 500 characters |
| Uploads, page imports and re-indexes per person per hour | 20, together |
| Indexing CPU, all workspaces together | 2 hours in the last 30 days |
| Pages in a PDF | 300 |
| Text in one document | 1.5 million characters |
| Size of a web page | 2 MB |

The Stage 2 limits still apply: 25 documents and 50 MB per workspace, 10 MB
per file. The "pro" numbers in the code are placeholders until Stage 8.

### Statuses

The statuses are the same as in Stage 2, with one new label: `processing` is
now shown as **Indexing** (it was "Checking").

### New failure reasons

| Code | What people see |
|---|---|
| `no_text` | We found no text in this PDF. If it's a scan, export it with selectable text (OCR) and upload it again. |
| `encrypted_pdf` | This PDF needs a password to open. Remove the password and upload it again. |
| `unreadable_pdf` | We couldn't read this PDF. Export it again (for example with Save as PDF) and upload the new copy. |
| `section_limit` | The search index has no room for this document. Delete a document to make room, then upload it again. |
| `page_address` | This address can't be imported. Use a public web page on a standard port (80 or 443). |
| `page_unreachable` | We couldn't load this page. Check that the address opens in your browser, then try again. |
| `page_not_found` | The site says there is no page at this address. It may have moved, or the address has a typing mistake. |
| `page_refused` | The site didn't let us read this page. It may need a sign-in, or block automated visits. |
| `page_redirects` | This address redirects more than 3 times. Import the address you end up on instead. |
| `page_too_large` | This page is too big or too complex to import. The limit is 2 MB. |
| `page_not_html` | This address isn't a web page. If it's a PDF or text file, download it and upload it here. |
| `page_no_text` | We found no text on this page. Some sites only show it once their scripts run. Save the page as a PDF and upload that instead. |

A failed **web page** always has a Retry button, because its site may have
been fixed since. A failed **file** only has one after "processing failed", as
in Stage 2.

### Who can do what

| | Owner | Admin | Agent |
|---|---|---|---|
| Search | Yes | Yes | Yes |
| See section counts and progress | Yes | Yes | Yes |
| Import a web page | Yes | Yes | No |
| Re-index | Yes | Yes | No |

---

## 13. The website code (`apps/web/src`)

### The Search page

All in `app/app/[slug]/search/`:

| File | What it does |
|---|---|
| `page.tsx` | The page: checks you're signed in and shows the form |
| `search-form.tsx` | The question box, the results, the highlights and the scores. It clears old results when you leave the page. |
| `actions.ts` | The Server Action `searchSections`: checks the question and your membership, gets the embedding, calls `search_chunks`, and sends back only what the page shows |

### The Documents page

In `app/app/[slug]/documents/`:

| File | What changed |
|---|---|
| `web-page-importer.tsx` | **New.** The "Import a web page" form. If you made a mistake, the address stays so you can correct it. |
| `document-list.tsx` | Shows progress, section counts, a page's address, why a refresh failed, and the Re-index button |
| `actions.ts` | New actions `importWebPage` and `reindexDocument` |
| `page.tsx` | A third meter: "Search sections, 126 of 2,000" |

The workspace menu (`workspace-nav.tsx`) gained a **Search** link.

### Helper files

| File | What it does |
|---|---|
| `lib/ingest/embed.ts` | Asks the service for a question's embedding, signed, and waits at most 10 seconds. If anything goes wrong it returns "none", and search uses words only. |
| `lib/search/results.ts` | Splits an extract into plain and highlighted parts, and writes the score labels |
| `lib/documents/page-address.ts` | Tidies a typed address: adds `https://`, removes `#...`, refuses obvious mistakes |
| `lib/documents/status.ts` | The new messages, and "Indexing: 32 of 126 sections" |
| `lib/documents/rows.ts` | How live messages update the list, now with progress. Live messages never carry names or addresses, so a new page title is read from the database. |
| `lib/validation.ts` | Checks for a search and for an imported address |

**A detail of the highlights:** the database marks matched words with two
invisible characters, and the page turns those into yellow marks. Everything
else is shown as plain text. So if a document contains HTML or a script, it's
displayed as text and never run.

---

## 14. The ingest service (`services/ingest`)

### Its addresses

| Address | Who calls it | What it does |
|---|---|---|
| `POST /v1/jobs` | The website, and now also the database for "continue" | Processes one job for up to about 40 seconds |
| `POST /v1/sweep` | The database, when something is due | Tidies up and processes due jobs |
| `POST /v1/embed` | The website | **New.** Turns a question into an embedding |
| `GET /healthz`, `GET /readyz` | Anyone | As in Stage 2 |

All three `POST` addresses need a valid signature.

### The files

All in `services/ingest/ingest/`:

| File | What it does |
|---|---|
| `main.py` | The addresses above |
| `worker.py` | Runs a job from start to end: read, split, save, embed, finish or continue |
| `extract.py` | **New.** Gets clean text and headings out of PDF, Markdown and text files |
| `chunking.py` | **New.** Cuts the text into sections |
| `embeddings.py` | **New.** Runs the AI model and counts tokens |
| `model_files.py` | **New.** Downloads, checks and shrinks the model at build time |
| `fetch.py` | **New.** Fetches one web page safely |
| `webpage.py` | **New.** Finds the title and main text of a web page |
| `files.py` | Stage 2's checks: is this a real PDF or text file? |
| `supabase.py`, `signing.py`, `config.py`, `log.py` | As in Stage 2, with one new setting in `config.py` |
| `__init__.py` | Switches off ONNX Runtime's usage reports to Microsoft before anything else loads |

### The main libraries

| Library | What for | Licence |
|---|---|---|
| `onnxruntime` | Runs the AI model | MIT |
| `tokenizers` | Cuts text into tokens | Apache 2.0 |
| `numpy` | Fast maths on lists of numbers | BSD |
| `pypdf` | Reads PDFs | BSD |
| `markdown-it-py` | Reads Markdown | MIT |
| `selectolax` | Reads HTML | MIT |

### Its settings

**You didn't have to add any new setting in Vercel.** These exist, with
defaults that are right for the live site:

| Setting | What it is | Default |
|---|---|---|
| `INGEST_MODEL_DIR` | The folder with the model | `models/`, next to the code |
| `INGEST_EMBEDDING_PRECISION` | `int8` or `fp32` | `int8` |
| `INGEST_DEV_PAGE_ORIGIN` | Lets our browser tests import a page from your own computer | Not set. The service refuses to start if it's set outside development. |

---

## 15. Measuring how good the search is

A normal test asks "does it work?". Search needs a different question: "how
*often* does it find the right thing?". That's what the **retrieval eval** in
`services/ingest/evals/` measures.

### What it's made of

- A made-up outdoor shop, **Larchwood Outdoor**, with 19 help documents that
  become 126 sections.
- **60 tuning questions.** We used these to choose the settings. 50 have an
  answer in the documents. 10 have none on purpose.
- **20 held-out questions.** They were written later, by a separate agent that
  never saw a score, and used once to make the final choice. It's like an exam
  with questions you haven't practised.

### The two scores

- **hit@5:** how often the right section is in the top 5. 92% means 46 out
  of 50.
- **MRR:** how *high* it is. First place counts 1, second 0.5, third 0.33,
  and so on, then we take the average.

### The results

Each cell is hit@5 / MRR:

| Kind of question | Tuning (50) | Held-out (20) |
|---|---:|---:|
| Paraphrase: other words than the document | 87% / 0.79 | 60% / 0.38 |
| Exact term: a code or name | 100% / 0.97 | 100% / 1.00 |
| Typo: misspelled words | 90% / 0.82 | not tested |
| Multi-section: needs two sections, both must be found | 90% / 0.60 | not tested |
| **All** | **92% / 0.81** | **80% / 0.69** |

**How to read this honestly:** the held-out column is the fairer one, because
the settings weren't chosen on it. Codes work very well. The weak spot is
paraphrases: 4 of 10 missed the top 5. With only 20 questions, one question is
worth 5 points, so don't read too much into small differences. Stage 4 should
look at paraphrases first.

### Questions with no answer

For the 10 questions the help centre can't answer, the best match scored 0.56
to 0.62. For the answerable ones, the best match scored 0.53 to 0.86. The two
ranges **overlap**, so a simple rule like "below 0.6 means I don't know" isn't
enough by itself. Stage 4 has to solve this for the "I'm not sure" answer.

### It protects us from now on

The eval runs on every pull request, as the check called `retrieval`. If
either score drops by more than 2 points, the change can't be merged. All the
comparisons are in
[evals/results/stage-3.md](../services/ingest/evals/results/stage-3.md).

---

## 16. Speed, CPU and cost

### Speed

| What | Time |
|---|---:|
| A small help article, from job to Ready (live) | 0.7 to 0.8 s |
| A web page with 6 sections (live) | 1.7 s |
| Embedding one section (laptop) | 50 ms on average |
| Embedding one question (laptop) | 16 ms |
| The search inside the database (laptop) | 4.5 ms (typical) |

"ms" is a thousandth of a second.

**The first request after a quiet time is slower.** Vercel puts a free service
to sleep when nobody uses it. Waking it up means loading Python, the libraries
and the model. That's called a **cold start**. It took 5.4 to 7.0 seconds
before our last fix, and 3.45 seconds after it (measured once). Awake, the
same request took 0.6 to 1.0 seconds.

### CPU: the thing we really spend

There is no bill per token, but Vercel's free plan includes **4 hours of CPU
in any 30 days**, for both projects together.

| | |
|---|---|
| CPU per section on the live site | 66 ms (measured on 4 articles, 24 sections) |
| Our own limit for indexing | 2 hours in the last 30 days |
| That is enough for | About 108,000 sections |
| Indexing everything the demo can hold (40,000 sections) | About 44 minutes |

The service measures the time it *really* used and the database adds it up per
day. When the limit is reached, people see: "The demo has used its indexing
budget for the last 30 days. Room opens up as older days drop out."

### What was used

From the Usage pages on 23 December 2026:

| Service | What | Used | Free limit |
|---|---|---:|---:|
| Vercel | CPU, last 30 days | 1 min 46 s | 4 hours |
| Vercel | Requests, last 30 days | 1,060 | 1,000,000 |
| Vercel | Data transfer, last 30 days | 45 MB | 100 GB |
| Vercel | Stored versions of the services | 1.73 GB | 10 GB |
| Supabase | Database size | 31 MB | 500 MB |
| Supabase | Live messages, since 15 December | 98 | 2,000,000 |

**Cost: $0 a month.** More in [running-costs.md](running-costs.md).

---

## 17. Keeping it safe

| Risk | What stops it |
|---|---|
| Seeing another workspace's text in search | RLS on the sections, a membership check in `search_chunks`, and tests that try it |
| Documents going to an AI company | The model runs inside our own service |
| ONNX Runtime sending usage reports to Microsoft | Switched off before it loads |
| Someone using our server to reach private computers | Only public addresses, checked again at every redirect (section 9) |
| A PDF or web page built to keep us busy | Limits on pages, size, nesting and text, and a page that is rebuilt before it's read |
| One person using up everyone's CPU | Hourly limits per person, limits per workspace, and the 2 hour budget |
| Someone calling `/v1/embed` directly | Needs a valid signature, like the other addresses |
| A changed or infected model file | Exact version and SHA-256 fingerprint, checked at every build |
| Private questions or addresses in logs | They're never logged. Logs hold ids, counts, times and error names. |
| HTML or scripts hidden in a document | Everything is shown as plain text |
| A package with a licence we can't use | A licence check on every pull request |

---

## 18. Testing

Numbers from the CI run on `main` after the last merge, all passing:

| Suite | After Stage 2 | Now | What Stage 3 added |
|---|---:|---:|---|
| Website unit tests (Vitest) | 89 | 148 | Search results, embedding requests, page addresses, progress and messages |
| Database tests (pgTAP) | 154 | 286 | `080-sections` (38), `090-search` (42), `100-web-pages` (52) |
| Python unit tests | 85 | 380 | Reading, splitting, the model, fetching, the eval |
| Python tests with a real local Supabase | 8 | 14 | Indexing in batches, re-indexing, search |
| Browser tests (Playwright) | 13 | 19 | The 6 below |
| Tests for our own check scripts | 0 | 14 | Licences and the uv version |

97% of the Python code is covered by the unit tests. The minimum is 85%.

**The 6 new browser tests:**

1. A Ready document shows its sections, re-indexes, and can be searched.
2. Leaving the Search page clears its results.
3. An agent can search but can't re-index.
4. Search never returns another workspace's sections.
5. A web page is imported, searched, refreshed, and kept when a refresh fails.
6. Private addresses and mistakes are refused with a reason.

**Testing the AI itself:** we compare our embeddings with reference embeddings
made by the official tool. The original model must be at least 0.999 similar,
and our small int8 copy at least 0.98.

---

## 19. GitHub automation

### On every change (`.github/workflows/ci.yml`)

There are now **seven** required checks. `retrieval` is new:

| Check | What Stage 3 changed |
|---|---|
| `hygiene` | Also checks that CI and the Docker image use the same version of `uv`, and tests our check scripts |
| `web` | Also checks the licences of all JavaScript packages (370) |
| `db` | More tests |
| `python (3.14)` | Also downloads the model, checks the licences of all Python packages (54), and fails if the service grows past 207 MB |
| `python (3.15)` | Skips the 19 tests that need the model, because ONNX Runtime has no version for Python 3.15 yet |
| `e2e` | Also runs the model for real |
| `retrieval` | **New.** Runs the eval and fails if search got worse |

The model is kept in GitHub's cache between runs, and its fingerprint is still
checked every time.

### Licence check

Some open-source licences would put conditions on our own code. The rule in
`CLAUDE.md` names which licences are allowed, and `pnpm check:licences`
enforces it. It also led us to remove `sharp`, an image library we didn't use,
because it brings along code under the LGPL licence.

---

## 20. Configuration files

| File | What Stage 3 changed |
|---|---|
| `services/ingest/pyproject.toml` | The new libraries. A separate group called `model` for the tool that only shrinks the model at build time. And the build command Vercel runs. |
| `services/ingest/vercel.json` | Ships the model with the service, leaves tests and the eval out |
| `services/ingest/Dockerfile` | Makes the model as part of the image |
| `services/ingest/evals/baseline.json` | The scores that `retrieval` compares with |
| `scripts/check-licences.mjs` | The licence check |
| `scripts/check-uv-version.mjs` | The `uv` version check |
| `pnpm-workspace.yaml` | Leaves `sharp` out |
| `.gitleaksignore` | One more made-up test secret (10 in total) |
| `justfile` | `just setup` also downloads the model; new command `just eval` |
| `CLAUDE.md` | The full licence rule, and "keep uv the same in CI and Docker" |

The model files are in `services/ingest/models/`, which git ignores.

---

## 21. Running it on your computer

You need Docker Desktop running, plus Node, pnpm, uv and just.

| Command | What it does |
|---|---|
| `just setup` | As before, and now also downloads the model and makes the int8 copy |
| `just dev` | Starts everything. Website on `http://localhost:3000`, service on `http://127.0.0.1:8001`. |
| `just eval` | **New.** Measures search quality and rewrites the report. It fetches the big fp32 model the first time (about 130 MB). |
| `just test` | Every check and every test suite |

**Try it:** run `just dev`, sign in as `ava@citedesk.test` (the sign-in link
arrives in the local inbox at `http://127.0.0.1:54324`), and upload a few files
from `services/ingest/evals/kb/`. Then open Search and ask "How long do
refunds take?".

---

## 22. What you set up

1. **Database:** pushed the 4 migrations with
   `pnpm exec supabase db push --remote`.
2. **GitHub:** made `retrieval` a required check on `main`, and merged all the
   pull requests.
3. **Old documents:** pressed **Re-index** once on the files from Stage 2.
   They were Ready, but had been added before sections existed.
4. **Live test:** in a test workspace, uploaded help articles, imported a web
   page, tried a private address, and asked test questions.
5. **Measuring:** read the size of the service in a Vercel build log, and the
   usage numbers on the Vercel and Supabase pages.

No new account, API key or paid plan was needed.

---

## 23. Problems we hit and fixed

| Problem | Cause | Fix |
|---|---|---|
| The planned search was worse than meaning alone (84% against 92%) | Everyday words like "order" pulled up wrong sections | Only exact codes are matched now, at half weight, proven on new questions |
| The same text got a slightly different embedding each time it had other neighbours | The int8 model picks its number scale from the whole batch | One text at a time |
| The first int8 copy lost too much precision | The simplest way of shrinking was too rough | A finer method, with a separate scale for each part of the model |
| A small web page kept the reader busy for over a minute | The HTML library is very slow on strange pages | Every page is rebuilt in a simple form first, with limits |
| Waking up the service took 5 to 7 seconds | At 232 MB it was over Vercel's 225 MB, so Vercel downloaded 33 packages at every start | The package that only shrinks the model is left out. Now 220 MB, and CI watches the size. |
| The CPU budget could be passed at the end of a month | We counted per calendar month, Vercel counts the last 30 days | We count the last 30 days too |
| Search still showed results of a deleted document | Next.js keeps a page you left in memory | The results are cleared when you leave the page |
| ONNX Runtime reports usage to Microsoft by default | It's built in | Switched off before the library loads |
| An unused image library had a licence we don't allow | Next.js brings `sharp` along | Removed it, and added a licence check |
| CI and the Docker image used different versions of `uv` | Updates only changed one of them | Both are pinned, and a check compares them |
| Browser tests failed on their test PDFs | The PDFs had no text, which is now a failure | The tests use real one-page PDFs with text |

---

## 24. Pull requests in this stage

| PR | What it did |
|---|---|
| [19](https://github.com/ali-hassan-dev/citedesk/pull/19) | Reading, splitting, embeddings, search, the Search page, the eval and the licence check (29 commits) |
| [20](https://github.com/ali-hassan-dev/citedesk/pull/20) | Importing a web page (9 commits) |
| [21](https://github.com/ali-hassan-dev/citedesk/pull/21) | Three more allowed licences, and `uv` pinned in CI (2 commits) |
| [23](https://github.com/ali-hassan-dev/citedesk/pull/23) | The 30-day budget, faster waking up, clearing old results, and marking the stage done (4 commits) |
| [15](https://github.com/ali-hassan-dev/citedesk/pull/15), [16](https://github.com/ali-hassan-dev/citedesk/pull/16), [17](https://github.com/ali-hassan-dev/citedesk/pull/17), [18](https://github.com/ali-hassan-dev/citedesk/pull/18), [22](https://github.com/ali-hassan-dev/citedesk/pull/22) | Routine package updates from Dependabot |

---

## 25. What's left, and what's next

**Nothing is left for Stage 3.** These are its known limits:

- **English only.** Another language needs another model and a Re-index of
  every document.
- **Scanned PDFs don't work,** because there is no text in them, only
  pictures.
- **Questions in very different words** than the document are the weak spot
  (section 15).
- **Web pages don't update by themselves.** Someone has to press Re-index.
- **The first request after a quiet time is slower** (section 16).

**Next, Stage 4:** the chat. It takes the 5 sections this stage finds, gives
them to a chat model, and streams back an answer that shows its sources. When
the sections don't hold the answer, it should say "I'm not sure". Tokens will
matter in a new way there: a hosted chat model counts every token it reads and
writes, and a free plan only includes so many.
