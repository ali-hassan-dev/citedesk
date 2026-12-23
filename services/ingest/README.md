# CiteDesk ingest service

A small Python service that reads every uploaded help document or imported web
page, splits it into sections, turns each section into an embedding, and marks
the document Ready or Failed. It also embeds the questions people search for.

## What it does

1. The web app saves a job in the database, then rings this service's
   doorbell (`POST /v1/jobs`) with the job id.
2. The service claims the job with a 5 minute lease, downloads the file from
   Storage into memory (10 MB at most), and checks it:
   - a PDF must start with `%PDF-` and end with `%%EOF`;
   - a `.md` or `.txt` file must be UTF-8 text, not empty, with no NUL bytes.
3. It computes the file's SHA-256 hash. If the workspace already has a Ready
   document with the same hash, the new one fails as a duplicate.
4. It reads the text, splits it into sections of up to 450 tokens and embeds
   them in batches of 16, saving after each batch. A long document carries on
   in a new request after 40 seconds.
5. It records the result through the `ingest_*` SQL functions, which only
   accept the lease it was given. A new index replaces the old one in one step.

A web page has no file: the service reads its address from the database and
fetches it with strict rules
([decision 0006](../../docs/decisions/0006-web-page-import.md)).

If the doorbell is lost, Supabase Cron calls `POST /v1/sweep` within a
minute. The sweep expires stuck uploads, deletes files of deleted documents,
and processes due jobs one at a time for up to 50 seconds.

Each request does its work and then returns. Nothing runs in the background.

## Endpoints

| Method | Path        | Signed | What it does                                                     |
| ------ | ----------- | ------ | ---------------------------------------------------------------- |
| GET    | `/healthz`  | No     | Returns 200 while the process runs.                              |
| GET    | `/readyz`   | No     | Makes one real Supabase request. 200 if it works, 503 if not.    |
| POST   | `/v1/jobs`  | Yes    | Body `{"job_id": "<uuid>"}`. Processes that job if it is waiting. |
| POST   | `/v1/sweep` | Yes    | Body `{}`. Does whatever is due, within a 50 second budget.      |
| POST   | `/v1/embed` | Yes    | Body `{"text": "..."}`. Returns the embedding of a question.     |

`/docs` and `/openapi.json` exist only when `INGEST_ENV=development`.

## Signing

Every POST must be signed with [Standard Webhooks](https://www.standardwebhooks.com):
headers `webhook-id`, `webhook-timestamp` and `webhook-signature`. The
signature is an HMAC-SHA256 of `{id}.{timestamp}.{body}`. Timestamps more than
5 minutes away are refused, and signatures are compared in constant time.

Three places sign or verify, all checked against the same test vectors in
`tests/fixtures/signing-vectors.json`:

- the web app signs the doorbell (npm `standardwebhooks`);
- the database signs the Cron sweep (`private.standard_webhook_headers`);
- this service verifies both (PyPI `standardwebhooks`).

To rotate the secret: set the new value as `INGEST_SIGNING_SECRET` and the old
one as `INGEST_SIGNING_SECRET_PREVIOUS` here, then update the web app and the
Vault secret, then remove the previous one.

## Settings

| Variable                         | Example                         | Notes                                        |
| -------------------------------- | ------------------------------- | -------------------------------------------- |
| `SUPABASE_URL`                   | `https://<project>.supabase.co` |                                              |
| `SUPABASE_SECRET_KEY`            | `sb_secret_...`                 | The dedicated `ingest_service` secret key.   |
| `INGEST_SIGNING_SECRET`          | `whsec_...`                     | Same value as the web app and Vault.         |
| `INGEST_SIGNING_SECRET_PREVIOUS` | `whsec_...`                     | Optional, only during a rotation.            |
| `INGEST_ENV`                     | `production`                    | `development` turns on `/docs`.              |

The secret key is sent only in the `apikey` header and never logged. Logs
are JSON lines with ids, attempt numbers and timings, never file contents.

## Running locally

From the repository root, `just setup` installs Python 3.14 with `uv` and
writes `services/ingest/.env`. Then `just dev` starts Supabase, the web app
and this service together. To run only the service:

```powershell
cd services/ingest
uv run --env-file .env uvicorn ingest.main:app --port 8001 --reload
```

Checks:

```powershell
uv run ruff check .
uv run ruff format --check .
uv run mypy
uv run pytest --cov
uv run pytest -m integration
```

The integration tests need the local Supabase running and
`SUPABASE_URL` and `SUPABASE_SECRET_KEY` set.

## Deploying

Production runs as its own Vercel project on the free Hobby plan, with Root
Directory `services/ingest`. Vercel reads the Python version from
`.python-version` and the app from `[tool.vercel]` in `pyproject.toml`.
`vercel.json` sets a 60 second limit and skips a build when nothing in this
folder changed since the last successful deployment
([scripts/vercel-ignore-build.sh](../../scripts/vercel-ignore-build.sh)).
Step by step setup is in [docs/setup.md](../../docs/setup.md).

The `Dockerfile` builds the same app as a container (non-root, pinned base
images, health check) for hosting anywhere else.

## Licences

All direct dependencies are MIT, BSD or Apache 2.0. Two indirect ones are
not: `certifi` (MPL-2.0, through httpx) and `typing-extensions` (PSF-2.0,
through pydantic). Both are used unmodified.
