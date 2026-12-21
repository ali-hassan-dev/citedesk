# Stage 2 explained: uploading help documents

This is a plain-words tour of everything Stage 2 added to CiteDesk: the
design, the database, the code, the settings, and how it all works together.
It's written for someone who has never built anything like this before.

---

## 0. Is Stage 2 complete?

**Yes.** Everything is merged into `main` and running live:

- The website is live at `https://citedesk-ai.vercel.app`, and you can sign in
  with an email link or with GitHub.
- The checking service is live at `https://citedesk-ingest.vercel.app`.
  `/healthz` answers `{"status":"ok"}` and `/readyz` answers
  `{"status":"ready"}`.
- A real upload reached **Ready** on the live site.
- The nightly backup runs by itself. Last night's run on `main` passed the
  restore check on all 10 tables and uploaded the encrypted file.
- The daily health check passes.

One item is left for the written Stage 2 report: the Vercel and Supabase
usage numbers after a full day of running.

---

## 1. The big picture

CiteDesk will be a support chatbot that answers customers from a business's
own help documents. Stage 1 built the foundation: sign-in, workspaces, roles
and invites.

**Stage 2 lets a business bring its documents in.** An owner or admin uploads
PDF, Markdown or text files. CiteDesk stores each file safely, checks that it
is usable, and shows everyone in the workspace each file's status as it
changes, live, without reloading the page.

Stage 2 does **not** read the text inside the files or answer questions yet.
That is Stage 3, and it will build on exactly these files.

**Key words:**

- **Document:** one uploaded file, plus what we know about it (name, size,
  status).
- **Job:** a to-do item that says "this document needs checking".
- **Ingest service:** a small Python program that does the checking. "Ingest"
  means "take in".
- **Doorbell:** a short message the website sends to the service: "a new job
  is waiting".
- **Sweep:** the safety net. Once a minute the database asks the service to
  catch up on anything that was missed.
- **Lease (lock):** while the service works on a job, the job is locked to
  it for 5 minutes, so no one else works on it at the same time.
- **Bucket:** a folder in Supabase Storage. Ours is called `documents` and is
  private.
- **Broadcast:** a live message pushed to everyone viewing the page, so the
  status changes on screen by itself.

---

## 2. Architecture: the pieces and how they talk

```
 Your browser
   |  1. "May I upload?"                 (Server Action on the website)
   |  2. the file itself  -------------------------------+
   |  3. "It's uploaded"                 (Server Action) |
   v                                                     v
 Website: Next.js on Vercel (citedesk-ai)        Supabase Storage
   |  4. doorbell: signed "job X is waiting"       (private "documents" bucket)
   v                                                     ^
 Ingest service: Python on Vercel (citedesk-ingest)      |
   |  5. claim the job, download the file  --------------+
   |  6. check it, then report Ready or Failed
   v
 Supabase database (Postgres)
   |  7. status changes are broadcast on a private channel
   v
 Every open Documents page in that workspace updates by itself

 Safety net: Supabase Cron, once a minute
   "Is anything waiting?"  If yes: a signed "please catch up" to the service.
```

| Part | What it is | Where it runs |
|---|---|---|
| Website | Next.js app: the Documents page, the uploader, the live list, the usage meters | Vercel project `citedesk-ai` |
| Database | Postgres tables, security rules and functions | Supabase |
| File storage | The private `documents` bucket | Supabase Storage |
| Live updates | One private broadcast channel per workspace | Supabase Realtime |
| Safety net | The `ingest-sweep` job, every minute | Supabase Cron, with `pg_net` to send web requests |
| Secret store | The service address and the signing secret, encrypted | Supabase Vault |
| Checking service | A Python (FastAPI) app | Vercel project `citedesk-ingest` |
| Tests and upkeep | Tests on every change, updates, health check, backups | GitHub Actions and Dependabot |

**Why two Vercel projects?** The website is JavaScript and the service is
Python. Each Vercel project builds one of them, from its own folder of the
same repository: `apps/web` and `services/ingest`.

---

## 3. The journey of one file

1. **You choose files.** The uploader first checks each one in your browser:
   only `.pdf`, `.md` or `.txt`, and at most 10 MB. A file that fails here
   never starts uploading.
2. **"May I upload?"** The website's `startUpload` action checks you're an
   owner or admin of the workspace (`requireMembership`). Then it calls the
   database function `start_document_upload`, which checks your role again and
   every limit. If all is well, it creates a row in `documents` with status
   **Uploading**, and the website hands your browser a one-time upload address
   for exactly that document.
3. **The file goes straight to Storage.** Your browser sends the file directly
   to the private bucket, to the path `{workspace id}/{document id}.{ext}`.
   The file never passes through the website's servers.
4. **"It's uploaded."** The `finishUpload` action calls `queue_document`. The
   database confirms the file really arrived, records its real size, sets the
   status to **Waiting**, and adds a job to `ingestion_jobs`.
5. **The doorbell rings.** Right after answering your browser, the website
   sends the service a small signed message: "job X is waiting". You never
   wait for this, because it runs after the reply (Next.js `after()`).
6. **The service checks the file.** It claims the job (status **Checking**,
   locked for 5 minutes), downloads the file and checks it:
   - not empty;
   - a PDF must start like a real PDF and end properly;
   - a text or Markdown file must be valid UTF-8 text;
   - not the same content as a document already in the workspace. It compares
     a SHA-256 "fingerprint" of the content, not the file name.
7. **It reports back.** The job finishes as **Ready**, or **Failed** with a
   reason. If something temporary went wrong (for example Storage didn't
   answer), the job waits 1 minute and tries again, then 5 minutes, and after
   the third try it fails with "processing failed".
8. **Your screen updates.** Every status change is broadcast to the workspace's
   private channel, `workspace:{id}:documents`. Every open Documents page in
   that workspace updates at once, and a screen reader announces the change.

**If the doorbell gets lost** (the service was restarting, or the request
timed out), the job is still saved in the database. Within a minute, the Cron
safety net notices it and asks the service to catch up. A file can be
delayed, but it can't be forgotten.

---

## 4. The main decisions, and why

### A to-do table plus a doorbell, instead of a queue product

Jobs live in our own `ingestion_jobs` table, next to the documents. They're
protected by the same security rules and tested with the same database tests.
The doorbell makes processing fast; the table makes sure nothing is lost; the
sweep catches anything the doorbell missed. The alternatives and their
trade-offs are written down in
[decisions/0002-ingestion-handoff.md](decisions/0002-ingestion-handoff.md).

### The browser uploads straight to Storage

If files went through the website, every upload would use the website's
server time, and Vercel limits how big a request to a function can be. Going
straight to Storage avoids both. Security doesn't suffer: Storage only accepts
the file at the exact path of a document that is still "uploading", from an
owner or admin of that workspace.

### Every request to the service is signed

The service's address is public, so anyone could try to call it. Each request
therefore carries a signature made with a shared secret (`whsec_...`), using
the Standard Webhooks method. The service checks the signature and refuses
anything signed more than 5 minutes away from now, so an old request can't be
replayed later.

Two senders sign requests: the website (for the doorbell) and the database
(for the sweep). Both are tested against the same test examples, so all three
programs agree on what a correct signature looks like.

The service also accepts a **previous** secret during a change of secret
(`INGEST_SIGNING_SECRET_PREVIOUS`), so you can replace the secret without
downtime.

### Locks and retries

A job is locked to one attempt for 5 minutes. To finish the job, an attempt
must show the lock's id. So if a slow attempt wakes up after its lock ran
out, it can't overwrite a newer attempt's result. If an attempt dies halfway,
the lock simply runs out and the sweep picks the job up again.

### A separate Python service

Stage 3 will read PDFs and prepare their text for search. Python has the best
free tools for that, under licences we allow (see the licence rule in CLAUDE.md).
Starting the service now, with only the file checks, means the pipeline is
already built and tested when that heavier work arrives.

### Live status through a private broadcast

The Documents page listens on a channel named after the workspace. The
channel is **private**: Supabase only lets a signed-in member of that
workspace listen, enforced by a security rule on `realtime.messages`. You
also switched off "Allow public access to channels", so no channel can be
public at all.

### Free plans, with guard rails

The project rule is that every service stays on a free plan, and no free
limit may ever take the demo down. So:

- uploads have limits per workspace, and the whole site stops accepting new
  files at 800 MB, which is 80% of Supabase's free 1 GB;
- a daily health check visits the site, which also stops Supabase from pausing
  the project after 7 quiet days;
- a nightly backup protects the data.

Details are in
[decisions/0003-running-on-free-plans.md](decisions/0003-running-on-free-plans.md)
and [running-costs.md](running-costs.md).

---

## 5. The database

Stage 2 added three migration files in `supabase/migrations/`:

| File | What it adds |
|---|---|
| `20261215090000_documents.sql` | Documents, jobs, limits, the Storage bucket, security rules and all upload and ingest functions |
| `20261215090100_ingest_cron.sql` | The once-a-minute safety net (Cron, `pg_net`, Vault) |
| `20261215090200_document_usage.sql` | The numbers behind the usage meters |

### The tables

**`documents`**: one row per uploaded file.

| Column | Meaning |
|---|---|
| `id`, `workspace_id` | Which document, and which workspace it belongs to |
| `name` | The original file name, for display only. It never goes into the storage path, so any language or emoji is fine. |
| `extension`, `content_type` | `pdf`, `md` or `txt`, and the matching type. The type always comes from the extension, never from the browser's guess. |
| `size_bytes` | The real size, recorded once the file arrived (1 byte to 10 MB) |
| `storage_path` | Worked out automatically: `{workspace_id}/{id}.{extension}` |
| `status` | `uploading`, `queued`, `processing`, `ready` or `failed` |
| `error_code` | Why it failed, from a fixed list. Only filled in when the status is `failed`; the database refuses anything else. |
| `duplicate_of` | For a duplicate, which document it copies |
| `content_sha256` | The content's fingerprint, used to spot duplicates |
| `uploaded_by`, `created_at`, `updated_at` | Who and when |

**`ingestion_jobs`**: the service's to-do list. Users never see this table;
they see the document's status instead.

| Column | Meaning |
|---|---|
| `document_id`, `workspace_id` | Which document to check |
| `status` | `queued`, `processing`, `succeeded` or `failed` |
| `attempts` | How many tries so far (at most 3) |
| `run_after` | The earliest time it may run. A retry moves this 1 or 5 minutes later. |
| `lease_id`, `locked_until` | The lock while an attempt is working on it |
| `last_error_code`, `started_at`, `finished_at` | What happened last, and when |

A document can only ever have **one** unfinished job, which the database
enforces with a unique index.

**`private.storage_cleanup`**: files waiting to be removed from Storage. When
a document row is deleted, a trigger adds its file here, and the sweep
removes it. Users get no delete rights on the bucket at all. This pattern is
called an "outbox".

**`private.upload_starts`**: one row per upload started, for the "uploads per
hour" limit. It's kept separately, so deleting a document doesn't reset your
count. Rows older than a day are cleared by the sweep.

The `private` schema is not reachable through the website's database
connection at all, which is why these two live there.

### The Storage bucket

The bucket `documents` is **private** (no public links), accepts only PDF,
Markdown and text, and refuses files over 10 MB. Its one security rule: a
file may only be uploaded to the exact path of a document that is still
"uploading", by an owner or admin of that document's workspace.

### Functions the website calls

Each one checks who you are and your role before doing anything.

| Function | What it does |
|---|---|
| `start_document_upload` | Checks the role and every limit, then creates the "uploading" row |
| `queue_document` | Confirms the file arrived, records its real size, creates the job |
| `retry_document` | Starts a new job for a document that failed with "processing failed" |
| `document_usage` | Returns the numbers for the meters: documents used and allowed, space used and allowed |

### Functions only the ingest service may call

These are named `ingest_*`. They run with the caller's own rights ("security
invoker"), and only `service_role`, which is the role the secret key gives,
may run them. Users can never call them.

| Function | What it does |
|---|---|
| `ingest_claim_job` | Locks one job for the doorbell |
| `ingest_claim_due_jobs` | Locks the jobs that are due, for the sweep |
| `ingest_complete_job` | Marks a job done: Ready, or Failed as a duplicate |
| `ingest_fail_job` | Marks an attempt failed, and schedules a retry or gives up |
| `ingest_housekeeping` | Fails uploads that never finished within 2 hours, fails jobs whose third attempt was cut off, and clears old rate-limit rows |
| `ingest_take_cleanup_batch` / `ingest_finish_cleanup` | Hands over files to delete from Storage, then forgets them once deleted |

### The safety net in the database

- `private.ingest_work_is_due()` answers one question in SQL: is anything
  waiting? That covers a job that's due, a job whose lock ran out, a file to
  clean up, or an upload stuck for over 2 hours.
- `private.ring_ingest_if_due()` runs every minute (Cron job `ingest-sweep`).
  If nothing is due, it does nothing. If something is, it reads the service
  address and signing secret from Vault, signs a request, and sends
  `POST /v1/sweep` through `pg_net`. Only the signature leaves the database,
  never the secret.
- If the Vault secrets aren't set, it quietly does nothing. That's why it was
  harmless before you added them.

### Automatic helpers (triggers)

- When a document is created, changes status, or is deleted, a trigger
  broadcasts the change to the workspace's private channel.
- When a document is deleted, a trigger queues its file in
  `private.storage_cleanup`.
- `updated_at` is refreshed on every change, as in Stage 1.

### Security rules (RLS)

The same rules as Stage 1 apply to every new table: row-level security is
on, and a workspace only ever sees its own rows.

- `documents`: members can read; owners and admins can delete. Nobody can
  insert or change rows directly; that only happens through the functions
  above.
- `ingestion_jobs`: no rules for users at all, so they can't see it.
- `realtime.messages`: only members of a workspace receive that workspace's
  document updates.

---

## 6. Limits, statuses and failure messages

### Limits on the free plan

| Limit | Value |
|---|---|
| Documents per workspace | 25 |
| Total size per workspace | 50 MB |
| Uploads per person per hour | 20 |
| Largest single file | 10 MB |
| File types | PDF, Markdown (`.md`), plain text (`.txt`) |
| Whole site's storage | 800 MB, then new uploads stop |

All of these live in one place, `private.plan_limits`. The "pro" numbers there
are placeholders until billing arrives in Stage 8.

### What the statuses look like on screen

| In the database | On screen |
|---|---|
| `uploading` | Uploading |
| `queued` | Waiting |
| `processing` | Checking |
| `ready` | Ready |
| `failed` | Failed, with a reason |

### Failure reasons

The database stores a short code; the website turns it into words. Technical
details stay in the service's logs, never on screen.

| Code | What people see |
|---|---|
| `empty_file` | This file is empty. |
| `wrong_type` | This isn't a real PDF, Markdown or text file. |
| `damaged_file` | This PDF looks damaged or cut off. |
| `not_utf8` | This text file isn't saved as UTF-8. |
| `too_large` | This file is over 10 MB. |
| `storage_limit` | This workspace is out of storage space. |
| `duplicate` | This is the same file as "(the original's name)". |
| `file_missing` | The file never arrived. |
| `upload_expired` | The upload didn't finish within 2 hours. |
| `processing_failed` | We couldn't check this file after 3 tries. |

Only "processing failed" shows a **Retry** button, because every other reason
is about the file itself, and trying again would fail the same way.

### Who can do what

| | Owner | Admin | Agent |
|---|---|---|---|
| See the document list and live status | Yes | Yes | Yes |
| Upload | Yes | Yes | No |
| Retry | Yes | Yes | No |
| Delete | Yes | Yes | No |

The website hides the buttons from agents, and the database refuses the
actions anyway.

---

## 7. The website code (`apps/web/src`)

### The Documents page

All in `app/app/[slug]/documents/`:

| File | What it does |
|---|---|
| `page.tsx` | The page itself: the usage meters, the uploader (owners and admins only) and the list |
| `document-uploader.tsx` | Picks files, checks them in the browser, then for each file: asks permission, uploads straight to Storage, says it's done. After a batch it refreshes the page once, so the meters update. |
| `document-list.tsx` | The live list. It listens on the private channel and updates rows as messages arrive. The heading count ("Documents (4)") is live too. |
| `actions.ts` | The four Server Actions: `startUpload`, `finishUpload`, `retryDocument`, `deleteDocument`. Each checks membership and role first. |

The workspace menu (`workspace-nav.tsx`) gained a **Documents** link.

**A detail of the live list:** a broadcast message only carries a document's
id and status. If a message arrives for a document the page hasn't seen yet,
for example a file another admin just uploaded, the list fetches that one row
from the database. While it does, further messages for that row wait in line,
so nothing arrives out of order. When the page reloads its data, the newer of
the two copies of each row wins. This came from a real bug, described in
section 15.

### Helper files

| File | What it does |
|---|---|
| `lib/documents/files.ts` | Which files are accepted, and the type each is stored with |
| `lib/documents/status.ts` | Status labels and failure messages in plain words, and which failures can be retried |
| `lib/documents/rows.ts` | How the live list adds, updates and removes rows |
| `lib/documents/server.ts` | Loads documents and usage for the page |
| `lib/ingest/doorbell.ts` | Signs and sends the doorbell, after the response. Failures are logged, never shown, because the sweep catches them anyway. |
| `lib/env.server.ts` | Reads the server settings and checks them. The signing secret must start with `whsec_`. |
| `lib/auth/permissions.ts` | Gained the rules for who may upload, retry and delete |

---

## 8. The ingest service (`services/ingest`)

A small Python web app built with **FastAPI**. It answers four addresses:

| Address | Who calls it | What it does |
|---|---|---|
| `POST /v1/jobs` | The website (doorbell) | Checks the signature, claims that one job, processes it |
| `POST /v1/sweep` | The database (Cron) | Checks the signature, does housekeeping, cleans up deleted files, processes due jobs for up to 50 seconds |
| `GET /healthz` | Anyone, and the health check | "The program is running" |
| `GET /readyz` | Anyone, and the health check | "The program can reach Supabase" |

Both `POST` addresses accept a body of at most 1 KB, which is only ever a job
id or nothing, and they never accept a file path or a web address.

### The files

All in `services/ingest/ingest/`:

| File | What it does |
|---|---|
| `main.py` | The four addresses above |
| `worker.py` | The work: claim, download, check, then complete or fail, always quoting the lock's id |
| `files.py` | The file checks (empty, PDF start and end, UTF-8 text) |
| `signing.py` | Checks signatures with the official Standard Webhooks library |
| `supabase.py` | Talks to the database functions and to Storage |
| `config.py` | Reads the settings once at start, and refuses to start without them |
| `log.py` | Logging. It never logs file contents or keys. |

### Its settings

| Setting | What it is |
|---|---|
| `SUPABASE_URL` | Your project's address |
| `SUPABASE_SECRET_KEY` | The `ingest_service` secret key. Only this service has it. |
| `INGEST_SIGNING_SECRET` | The shared `whsec_...` secret |
| `INGEST_SIGNING_SECRET_PREVIOUS` | Optional, only while you replace the secret |

### Around the code

| File | What it does |
|---|---|
| `pyproject.toml` | The project: packages, Python 3.14 or newer, and settings for the tools below |
| `uv.lock` | The exact version of every package, so every install is identical |
| `.python-version` | `3.14`. Vercel reads this to pick the Python version. |
| `vercel.json` | A 60 second time limit, tests left out of the deployed copy, and the skip-build rule |
| `Dockerfile` | Builds the same service as a container, for anyone who hosts it elsewhere. It runs as a normal user, not an administrator. CI builds and starts it on every change. |

**Tools:** `uv` installs Python and the packages; `ruff` checks style and
common mistakes; `mypy` checks types strictly; `pytest` runs the tests, and
fails if less than 85% of the code is tested.

**Why the folder is `services/ingest/ingest`:** the outer folder is the
service (settings, tests, Dockerfile); the inner one is the Python package
(the code). Vercel looks for the app at `ingest/main.py` right next to
`pyproject.toml`. That's the standard "flat layout"; Django and FastAPI's own
repositories use it too.

---

## 9. Keeping it safe

| Risk | What stops it |
|---|---|
| The secret key leaking into the website | It lives only in the ingest service. CI fails if `SUPABASE_SECRET_KEY` or `sb_secret_` appears anywhere in `apps/web`. |
| Someone calling the service directly | Every request must be signed, and signatures older than 5 minutes are refused |
| A replayed or tampered request | The signature covers the body, its id and its time |
| Reading another workspace's files or status | RLS on every table, a private bucket, a private broadcast channel |
| Uploading anywhere in Storage | Only to the exact path of your own "uploading" document |
| A disguised file | The type comes from the extension and is checked again by the database and the service |
| Secrets in logs | The service never logs file contents or keys |
| A secret committed by mistake | gitleaks in CI, plus GitGuardian and GitHub secret scanning |
| A package with a known security hole | `pip-audit` checks the Python packages on every change; Dependabot proposes updates |
| A bad brand-new release | pnpm only installs versions at least 1 day old; Python and Docker updates wait 3 days |
| The backup being readable by others | It's encrypted with age before upload, to your post-quantum key |

Two notes on things that looked alarming but weren't:

- **The test secrets.** The tests use made-up signing secrets that start with
  `whsec_`. GitGuardian and GitHub flag them because Stripe's real secrets
  start the same way. We checked each one: all are in test files, and decoded
  they read like "unit test signing secret only". You marked them as test
  values, and `.gitleaksignore` lists them by exact fingerprint.
- **The Next.js security release.** Next.js 16.5.2 fixed 8 security problems,
  including a way past the sign-in check in the proxy. We updated to it once
  it had been public for a day.

---

## 10. Testing

Numbers from the CI run on `main`, all passing:

| Suite | Tests | What Stage 2 added |
|---|---|---|
| Website unit tests (Vitest) | 89 in 9 files | Files, statuses, list updates, doorbell signing |
| Database tests (pgTAP) | 154 in 8 files | `060-documents` (43) and `070-ingestion` (43) |
| Python unit tests | 85, on Python 3.14 and again on 3.15 | All of them |
| Python tests against a real local Supabase | 8 | All of them |
| Browser tests (Playwright) | 13 | The 8 document tests below |

**The 8 browser tests for documents:**

1. An upload reaches Ready live, without reloading the page.
2. A fake PDF shows Failed with its reason.
3. Several files at once each reach their status live, and a duplicate names
   its original.
4. Files the browser refuses never start uploading.
5. Retry processes a document again after a processing failure.
6. Deleting a document removes it and queues its file for cleanup.
7. An agent can see documents but has no upload, retry or delete buttons.
8. Workspace B never sees workspace A's documents or their live updates.

**The signing test examples** (`tests/fixtures/signing-vectors.json`) are
checked by Vitest, pytest and pgTAP, so the website, the service and the
database all sign identically.

---

## 11. GitHub automation

### On every change (`.github/workflows/ci.yml`)

Six checks must pass before anything is merged into `main`:

| Check | What it does |
|---|---|
| `hygiene` | No long dashes, no secret key in the website, gitleaks |
| `web` | Lint, types, Vitest, and a production build |
| `db` | Builds the database from the migrations, checks the SQL for mistakes, and runs the pgTAP tests |
| `python (3.14)` | ruff, mypy, pytest with coverage, pip-audit, then builds the Docker image and checks it answers and doesn't run as an administrator |
| `python (3.15)` | ruff, mypy and pytest on the next Python version |
| `e2e` | Starts local Supabase and both apps, runs the Python integration tests and the browser tests |

### Daily health check (`.github/workflows/health.yml`)

Every day it opens the website and `/readyz` on the service, with retries.
If either fails, GitHub emails you. It reads the two addresses from the
repository variables `WEB_URL` and `INGEST_SERVICE_URL`. It also keeps
Supabase's free project active. One catch: GitHub turns off scheduled
workflows after 60 days without any activity in the repository.

### Nightly backup (`.github/workflows/backup.yml`)

Every night, scheduled for 02:41 UTC. GitHub often starts scheduled runs a
few hours late; that's normal on the free plan.

1. Install age 1.4.0, checked against its exact checksum.
2. Build a fresh, empty database from the migrations, on the runner.
3. Count the rows in every table of the live database.
4. Dump the live database through the **session pooler**: the roles, all
   rows of the `auth`, `public` and `private` schemas, and a copy of the
   schema for reference.
5. Load the dump into the fresh database and compare row counts with live.
   This is the **restore check**: a backup that has never been restored is
   only a hope.
6. Encrypt everything with age to your public key, and delete the
   unencrypted copies.
7. Upload the encrypted file, kept for 7 days.

It needs the secrets `SUPABASE_DB_URL` and `BACKUP_AGE_PUBLIC_KEY`. The
private key that opens backups is only in your password manager.

**Not in the backup:** the uploaded files themselves (and Storage's own
records of them), the Vault secrets, and things the migrations create again
(Storage and Realtime rules, the Cron job). How to restore is in
[setup.md](setup.md), section "Restoring a backup".

### Dependabot (`.github/dependabot.yml`)

Proposes updates every Monday: npm packages, GitHub Actions, and now also the
service's Python packages (`uv`) and Docker base images, which wait 3 days
after a release. We closed its proposal to move the Docker image to Python
3.15, because production runs 3.14.

---

## 12. Configuration files

| File | What it controls |
|---|---|
| `apps/web/vercel.json` | The website's skip-build rule |
| `services/ingest/vercel.json` | The service's time limit, what's left out, and its skip-build rule |
| `scripts/vercel-ignore-build.sh` | The skip-build rule itself: build unless none of the project's files changed since its last successful deployment. A first deployment and every Redeploy always build. |
| `services/ingest/pyproject.toml` | The Python project and its tools, including `[tool.vercel] entrypoint = "ingest.main:app"` |
| `pnpm-workspace.yaml` | `minimumReleaseAge: 1440`: install a package version only once it's a day old |
| `.gitleaksignore` | The 9 reviewed test secrets, by exact fingerprint |
| `.github/dependabot.yml` | Which updates are proposed, and how long they wait |
| `scripts/check-web-secrets.mjs` | Fails if the secret key appears in the website |
| `scripts/backup/row-counts.sql` | Counts rows for the restore check |
| `scripts/write-local-vault.mjs` | Puts the local service address and secret into your local database's Vault |
| `scripts/dev.mjs` | Runs the website and the service side by side |

---

## 13. Running it on your computer

You need Docker Desktop running, plus Node, pnpm, uv and just.

| Command | What it does |
|---|---|
| `just setup` | Installs everything (packages, Python 3.14, the test browser), starts local Supabase, and writes your local keys and Vault secrets |
| `just dev` | Starts Supabase, the website (`http://localhost:3000`) and the service (`http://127.0.0.1:8001`, with API docs at `/docs`) |
| `just test` | Runs every check and every test suite |
| `just test-python` | Only the service's style, type and unit checks |
| `just test-integration` | The service's tests against local Supabase |
| `just test-db` | Only the database tests |
| `just seed` | Rebuilds the local database with demo data |
| `just stop` | Stops local Supabase |

Locally, the Cron safety net reaches the service through
`host.docker.internal`, which Docker Desktop provides. Without it, only the
safety net is quiet; the doorbell still works.

---

## 14. What you set up

### Supabase (Free plan)

1. Organization `CiteDesk`, project `citedesk`, in the East US region.
2. Kept the Data API on, with API access and RLS on for new tables.
3. Linked the project and pushed the 4 migrations with
   `supabase db push --remote`. That also switched on Cron and `pg_net`.
4. Realtime: turned **off** "Allow public access to channels".
5. API keys: copied the publishable key, and created the secret key
   `ingest_service`.
6. Vault: stored `ingest_service_url` and `ingest_signing_secret`. The ID
   that `create_secret` returned is just the new entry's label in Vault, not
   a secret.
7. Authentication, URL Configuration: Site URL
   `https://citedesk-ai.vercel.app`, and the redirect
   `https://citedesk-ai.vercel.app/**`.
8. Authentication, GitHub provider: on, with the OAuth app's Client ID and
   Secret, and "Allow users without an email" **off**, because invites are
   matched by email.

### Vercel (Hobby plan)

| Project | Root Directory | Settings |
|---|---|---|
| `citedesk-ingest` | `services/ingest` | `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `INGEST_SIGNING_SECRET`, all **Production** only. Previews of the website use this production service too. |
| `citedesk-ai` | `apps/web` | `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `INGEST_SERVICE_URL`, `INGEST_SIGNING_SECRET` and `NEXT_PUBLIC_AUTH_GITHUB_ENABLED` (as **Config**), for **Production and Preview** |

### GitHub

- Repository **variables** `WEB_URL` and `INGEST_SERVICE_URL`, for the health
  check.
- Repository **secrets** `SUPABASE_DB_URL` (the session pooler address with
  your password) and `BACKUP_AGE_PUBLIC_KEY` (your `age1pq1...` key).
- An **OAuth app** called CiteDesk, for "Sign in with GitHub", with the one
  redirect address pointing at Supabase.
- Closed the 7 secret scanning alerts as "used in tests".
- Required checks on `main`: the six listed in section 11.

### On your computer

- age 1.4.0, and a post-quantum backup key made with `age-keygen`. The
  private key is in your password manager; the file is deleted.

### Cost

**$0 a month.** Vercel Hobby is for non-commercial use, so the website moves
to Vercel Pro before taking real payments in Stage 8. Limits and the upgrade
order are in [running-costs.md](running-costs.md).

---

## 15. Problems we hit and fixed

| Problem | Cause | Fix |
|---|---|---|
| When several files were uploaded at once, new rows only appeared after the whole batch | A page refresh after each file waited behind the next file's upload | The list fetches unknown rows itself, and the page refreshes once per batch |
| The first restore check didn't restore the way a real one would | It loaded the dump differently from a restore into a new project | It now builds a fresh database from the migrations and loads the data as the `postgres` role, the same way a real restore works |
| The Supabase CLI had no `--db-url` option | CLI version 3 changed it | Use `--remote` everywhere, which is also why `db push` needs `--remote` |
| `db push` "succeeded" but changed nothing live | Without `--remote`, the CLI targets the local database | The guide now says `db push --remote`, with a `--dry-run` first |
| gitleaks and GitGuardian flagged secrets | Made-up test secrets that look like Stripe's | Reviewed one by one, then listed by exact fingerprint |
| A CI run failed with "port already in use" | GitHub's machine happened to use one of Supabase's fixed ports for an outgoing connection | CI reserves ports 54320 to 54329 before starting Supabase |
| Supabase refused the key name `ingest-service` | Key names can't contain hyphens | Renamed to `ingest_service` in the docs |
| The service's first Vercel build failed | Vercel looked for `ingest/main.py`, but the code was in `src/ingest/` | Moved the package out of `src/` |
| The website's first Vercel build was skipped | The skip rule only compared with the previous commit, which only touched `services/` | It now compares with the last successful deployment |
| `age-keygen` said "Access is denied" | PowerShell had opened in `C:\Windows\System32` | Run it from your own folder (`cd $HOME`) |
| The first real backup failed to encrypt | age 1.4 makes post-quantum keys; the runner had Ubuntu's age 1.1 | The workflow installs the official age 1.4.0, checked by checksum |
| A Next.js security release came out | 8 security problems in 16.5.1 | Updated to 16.5.2 |

---

## 16. Pull requests in this stage

| PR | What it did |
|---|---|
| #6 | Stage 2 itself (37 commits) |
| #8, #9 | Dependabot updates: uv in the Docker image; npm packages including the Supabase CLI 3.6.0 and Playwright 1.66 |
| #10 | The secret key name |
| #11 | Moved the Python code out of `src/`, so Vercel finds it |
| #12 | The new skip-build rule |
| #13 | Next.js 16.5.2, and pnpm's one-day rule written down |
| #14 | age 1.4.0 for post-quantum backup keys, and clearer backup docs |
| #5, #7 | Closed: #5 was replaced by #9; #7 would have moved the Docker image to Python 3.15 while production runs 3.14 |

---

## 17. What's left, and what's next

**Left for Stage 2:** the usage numbers from Vercel and Supabase after a full
day, for the written report.

**Optional, later:** email for everyone (Resend) needs a domain you own, and
domains usually cost money. Until then, other people sign in with GitHub, and
you can send invite links yourself.

**Next, Stage 3:** reading the text inside the documents, splitting it into
pieces, and preparing it so the chatbot can find the right passage and cite
it. The ingest service you now run is where that work will happen.
