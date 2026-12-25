# 0004: Run a small open embedding model inside our own service

- Status: accepted
- Decided in: Stage 3 (December 2026)

## Context

Search needs an embedding, a list of numbers that captures meaning, for every
section of every document and for every question. The model that makes them
has to:

- cost nothing and need no credit card (decision 0003);
- turn documents into embeddings without sending them to anyone else;
- fit in a Vercel Hobby function, and leave room in its 4 hours of CPU a month;
- be good enough on real help-centre questions, measured, not assumed.

## Decision

- **Model:** [BAAI/bge-small-en-v1.5](https://huggingface.co/BAAI/bge-small-en-v1.5)
  (MIT licence), 384 numbers per embedding, pinned to commit `5c38ec7`.
- **Runtime:** ONNX Runtime, inside the ingest service, one CPU thread. The
  web app asks the service for a question's embedding over a signed request.
- **Weights:** int8. The build downloads the official fp32 ONNX file, checks
  its SHA-256, and makes 8-bit weights from it with ONNX Runtime's
  `quantize_dynamic` (per channel). The result is checked against a pinned
  SHA-256 too, so every build ships the same bytes.
- **Use:** CLS pooling and unit length, as the model card says. Questions get
  the card's instruction ("Represent this sentence for searching relevant
  passages: "), sections don't.
- **Files:** no model in git. The build fetches from Hugging Face at the
  pinned commit and falls back to a copy on this repository's GitHub
  Releases. `vercel.json` ships `models/**` with the function and leaves the
  tests and the eval out.
- **Model id on every run:** each indexing run stores the model id
  (`BAAI/bge-small-en-v1.5@5c38ec7...:int8`), and search only compares a
  question with sections built by the same model. Changing the model can
  never mix two spaces of meaning.

## Evidence

From the retrieval eval ([results](../../services/ingest/evals/results/stage-3.md)),
on 60 tuning questions over a 19-document demo help centre:

| Check | Result |
| --- | --- |
| Meaning search, fp32 vs int8 (hit@5 / MRR) | 92% / 0.81 for both |
| Same vectors as the official model (tests, against reference embeddings made with sentence-transformers) | cosine at least 0.999 for fp32 and 0.98 for int8 |
| CPU per section, int8 vs fp32 (mean) | 50 ms vs 60 ms on the eval machine |
| CPU per section on the live site, int8, reading the file included | 66 ms (four help articles, 24 sections) |
| Model file size, int8 vs fp32 | 33 MB vs 127 MB |

The plan was to keep int8 unless it lost more than 1 point of hit@5. It lost
nothing, and it is smaller and faster, so int8 is what the service runs.

## Options considered

| Option | Why not, for now |
| --- | --- |
| Cloudflare Workers AI (hosted bge models) | Free daily allowance, but customer documents would leave our service for another provider, and it adds an account and an API key. Stage 4 looks at it for the chat model, where we need a hosted model anyway. |
| A paid embeddings API | Needs a card, and sends documents to a third party. |
| A local multilingual model (for example multilingual-e5-small) | Handles many languages, but has about 3.5 times the parameters (118M vs 33M), most of them in its larger vocabulary, so a much bigger bundle. We haven't measured it on our eval. The demo is English; this is the first switch to make if a customer needs other languages. |
| fp32 weights at run time | Four times the file size and slower, with no quality gain in the eval. |

## Consequences

- Embeddings run inside our own service, so indexing and searching send no
  documents to another company. **Changed in Stage 4:** to write an answer, the
  question and the few matching sections are sent to Cloudflare Workers AI,
  which [says it doesn't train on them](https://developers.cloudflare.com/workers-ai/platform/data-usage/)
  (checked on 26 December 2026). See [decision 0007](0007-chat-model.md).
- ONNX Runtime reports usage events to Microsoft by default. The service
  switches that off before the library loads.
- English only, until we switch models.
- Switching models means re-indexing every document. The stored model id
  makes that safe: old sections are ignored until their document is rebuilt.
- CPU is the limit on indexing. The service records the real CPU time of
  every run, and new indexing stops once the last 30 days have used half of
  Vercel Hobby's 4 hours. See [running-costs.md](../running-costs.md).
- The model and its libraries make the service big. When everything together
  passes 225 MB, Vercel leaves packages out and downloads them each time the
  service wakes up. So the `onnx` package, which only makes the int8 file
  during the build, is not part of the service, and CI fails if the packages
  and the model grow past 207 MB.
