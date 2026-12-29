# Setup

## Run it on your computer

You need Node 26, pnpm (the version in `package.json`), Docker,
[just](https://github.com/casey/just) and [uv](https://docs.astral.sh/uv/).

```sh
just setup   # install packages, two test browsers and Python 3.14, start local Supabase,
             # write .env.local and services/ingest/.env, store the local Vault secrets
just dev     # web app on http://localhost:3000, ingest service on http://127.0.0.1:8001
just test    # every test suite
```

Both commands work in PowerShell. `just dev` runs the web app and the ingest
service side by side, with each line of output labelled.

`just setup` also downloads the embedding model (BAAI/bge-small-en-v1.5, MIT
licence) into `services/ingest/models/`, checks it against pinned SHA-256
hashes and makes the int8 copy the service runs (about 33 MB). The model is
never committed. `just eval` measures search quality on a demo help centre;
see [services/ingest/evals/README.md](../services/ingest/evals/README.md).

The Playground needs a chat model. Fill in `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN` in `.env.local` (step 8 below says where to get them)
and restart `just dev`. Without them it says it can't answer, and everything
else works. The tests use a made-up model and need no key.

To see the widget on another website, switch it on in the app, add
`http://127.0.0.1:4000` to its websites, and start the demo shop with the key from
the Widget page:

```sh
WIDGET_KEY=wk_... pnpm --filter @citedesk/demo-store dev                 # bash, zsh
$env:WIDGET_KEY = "wk_..."; pnpm --filter @citedesk/demo-store dev      # PowerShell
```

Open it at http://127.0.0.1:4000 and not at localhost: to the browser, that
makes it a different website from the app, like a real shop.

Local Cron calls the ingest service at `http://host.docker.internal:8001`
every minute when something is due. If Docker can't reach your computer that
way, uploads still work through the doorbell; only the safety net is idle.

Local Supabase gives you a database, auth and a test inbox. Every email the
app sends locally (sign-in links, invites) lands in Mailpit at
http://127.0.0.1:54324, nothing goes out to real addresses.

Two demo users are seeded: `ava@citedesk.test` (owner of Northwind Outdoor)
and `ben@citedesk.test` (owner of Harbor Books). Sign in with either address,
then open the link from Mailpit. `just seed` resets the database to this
state.

## Things only the owner can set up

These need accounts and keys, so they are done by hand, once.

### 1. Supabase cloud project

1. Create a project at supabase.com. Pick a region close to your users.
2. Link and push the schema:
   `pnpm exec supabase link --project-ref <your-ref>` then
   `pnpm exec supabase db push --remote`. Without `--remote`, the CLI pushes
   to the local database instead.
3. In Authentication, URL Configuration, set the Site URL to
   `https://citedesk-ai.vercel.app` and add
   `https://citedesk-ai.vercel.app/**` to the redirect URLs.
4. Copy the project URL and the publishable key for Vercel (step 4).

### 2. Email for sign-in links and invites

Supabase's built-in email only delivers to members of your Supabase team, so
real users need your own SMTP provider (Resend, Postmark, Amazon SES or
similar).

1. In Supabase, Authentication, SMTP Settings: add the provider's host,
   port, user and password. This sends the sign-in emails.
2. In Vercel (step 4): set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
   `SMTP_PASS` and `SMTP_FROM`. This sends the invite emails.

Without SMTP in Vercel, invites still work: the admin copies the link shown
after sending.

### 3. GitHub login (optional)

1. On GitHub: Settings, Developer settings, OAuth Apps, New OAuth App.
   - Homepage URL: `https://citedesk-ai.vercel.app`
   - Callback URL: `https://<your-ref>.supabase.co/auth/v1/callback`
2. In Supabase, Authentication, Providers, GitHub: paste the client id and
   secret, and turn it on.
3. In Vercel, set `NEXT_PUBLIC_AUTH_GITHUB_ENABLED=true` and redeploy.

For GitHub login on your computer, create a second OAuth app with the callback
`http://127.0.0.1:54321/auth/v1/callback`. Set
`SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID` and
`SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET` in your shell, set `enabled` to `true`
under `auth.external.github` in `supabase/config.jsonc` (don't commit that
change), and restart Supabase.

### 4. Vercel

1. Import the GitHub repo. Project name: `citedesk-ai`. Root directory:
   `apps/web`.
2. Settings, General: Node.js version 26.x.
3. Environment variables (Production and Preview):
   - `NEXT_PUBLIC_SITE_URL` = `https://citedesk-ai.vercel.app`
   - `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
     from step 1
   - the `SMTP_*` values from step 2
4. Deploy.

### 5. Supabase: Cron, pg_net, Realtime and the service's key

1. Push the Stage 2 migrations: `pnpm exec supabase db push --remote`
   (add `--dry-run` first to see what it will apply). They turn on
   the `pg_cron`, `pg_net` and Vault extensions. If the push stops at an
   extension, turn it on in Database, Extensions and push again. If
   `pg_cron` or `pg_net` can't be turned on for a Free project, stop here:
   the fallback is a GitHub Actions schedule every 5 minutes, which needs a
   code change first.
2. In Integrations, Cron, check that the job `ingest-sweep` runs every
   minute. It only calls the service when something is waiting.
3. In Realtime, Settings, turn off "Allow public access". Then every channel
   has to pass the RLS policy, so only a workspace's members hear its updates.
4. In Project Settings, API Keys, create a new secret key named
   `ingest_service`. It goes only into the service project (step 6). Never
   put it in the web project: CI fails if `SUPABASE_SECRET_KEY` or
   `sb_secret_` appears anywhere under `apps/web`.

### 6. The ingest service on Vercel

1. Make a signing secret (any terminal):

   ```sh
   node -e "console.log('whsec_' + require('crypto').randomBytes(32).toString('base64'))"
   ```

2. In Vercel, add a new project from the same GitHub repo. Name:
   `citedesk-ingest`. Root Directory: `services/ingest`. Vercel finds the
   FastAPI app through `pyproject.toml` and the Python version in
   `.python-version`.
3. Environment variables (Production):
   - `SUPABASE_URL` = `https://<your-ref>.supabase.co`
   - `SUPABASE_SECRET_KEY` = the `ingest_service` key from step 5
   - `INGEST_SIGNING_SECRET` = the secret from step 6.1
4. Deploy. Then check both URLs in a browser:
   - `https://citedesk-ingest.vercel.app/healthz` shows `{"status":"ok"}`
   - `https://citedesk-ingest.vercel.app/readyz` shows `{"status":"ready"}`
5. Leave Deployment Protection at its default: previews need a Vercel login,
   production is public. Only signed requests get past `/v1/...`.

The build downloads and checks the embedding model and makes its int8 copy
(`[tool.vercel.scripts]` in `services/ingest/pyproject.toml`); nothing to
set. To see how big the deployed function is, add the environment variable
`VERCEL_ANALYZE_BUILD_OUTPUT` = `1` to a Preview deployment and read the
build log. If the log says "exceeds the standard size; optimizing
dependencies", the service has passed 225 MB and will be slow to wake up: see
[decision 0004](decisions/0004-embedding-model.md).

The 60 second limit is in `services/ingest/vercel.json`. Both projects skip
a build when none of their files changed since their last successful
deployment: the service watches `services/ingest`, the web app everything
outside `services/`. A project's first deployment and every Redeploy always
build. The rule is in `scripts/vercel-ignore-build.sh`, and both
`vercel.json` files run it. Nothing to set by hand.

### 7. Connect the web app and the database to the service

1. In the `citedesk-ai` Vercel project, add for Production and Preview:
   - `INGEST_SERVICE_URL` = `https://citedesk-ingest.vercel.app`
   - `INGEST_SIGNING_SECRET` = the same secret as the service

   Previews use the production service too. Redeploy.
2. In Supabase, SQL Editor, store the same two values in Vault for the Cron
   safety net (don't save the query as a snippet):

   ```sql
   select vault.create_secret('https://citedesk-ingest.vercel.app', 'ingest_service_url');
   select vault.create_secret('whsec_...', 'ingest_signing_secret');
   ```

3. Upload a file in the app and watch it turn Ready.

**Changing the signing secret later:** set the old value as
`INGEST_SIGNING_SECRET_PREVIOUS` on the service and the new one as
`INGEST_SIGNING_SECRET` everywhere (service, web project, Vault with
`vault.update_secret`). Once all three are redeployed, remove the previous one.

### 8. Chat: Cloudflare Workers AI

The order matters: the database and the secrets come before the code that needs
them. If a secret is missing, the Playground says "The chat isn't set up yet."
and nothing is used.

1. Create a free account at dash.cloudflare.com. No payment card is needed. If
   it asks for one, or for a paid plan, stop: this project uses no service that
   needs one.
2. Open **Workers AI**, then **Use REST API**. Choose **Create a Workers AI
   API Token**, check that it lists `Workers AI - Read` and `Workers AI -
   Edit`, and create it. Copy the token (it is shown once) and the **Account
   ID** from the same page.
3. Push the chat migration: `pnpm exec supabase db push --remote` (add
   `--dry-run` first to see what it will apply).
4. Make a second signing secret, only for chat:

   ```sh
   node -e "console.log('whsec_' + require('crypto').randomBytes(32).toString('base64'))"
   ```

5. In Supabase, store it in Vault (SQL Editor, don't save the query as a
   snippet):

   ```sql
   select vault.create_secret('whsec_...', 'chat_signing_secret');
   ```

6. In the `citedesk-ai` Vercel project, add for Production and Preview:
   - `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from step 8.2
   - `CHAT_SIGNING_SECRET` = the secret from step 8.4
7. Deploy the code (merge the pull request, or redeploy).
8. Ask a question in the Playground, reload the page, and check that the
   answer is still there. If every question ends in "Something went wrong",
   the secret in Vercel and the one in Vault are probably not the same.

**Another model:** `CHAT_MODEL` picks the first choice from
`apps/web/src/lib/chat/models.ts`. Blank is the default. `claude-haiku-5-5`
also needs `ANTHROPIC_API_KEY`. That key is prepaid and costs money, so switch
auto-reload off in the Claude Console.

### 9. Health check and backups (GitHub)

1. Repository variables (Settings, Secrets and variables, Actions,
   Variables): `WEB_URL` = `https://citedesk-ai.vercel.app` and
   `INGEST_SERVICE_URL` = `https://citedesk-ingest.vercel.app`. The daily
   Health workflow checks both. A failed run emails you.
   To check the chat models too, add the repository secrets
   `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (`gh secret set <name>`
   asks for the value).
2. Install age (`winget install FiloSottile.age` on Windows) and make a key
   pair. Run it from your own folder (`cd $HOME` first): Windows doesn't let
   programs write to `C:\Windows\System32`, where PowerShell can open.

   ```sh
   age-keygen -o citedesk-backup-key.txt
   ```

   It prints the public key. With age 1.4 or newer it starts with
   `age1pq1`: a post-quantum key, designed so files encrypted today stay
   safe against future quantum computers too. The backup workflow installs
   age 1.4 to match. Keep `citedesk-backup-key.txt` offline, for example
   as a secure note in your password manager, then delete the file. Never
   commit it or upload it to GitHub: without it, nobody can read the backups.
3. In Supabase, click **Connect**, then **Direct**, and choose **Session
   pooler** (port 5432). Put your database password in the string. The
   direct connection only works over IPv6, which GitHub's runners don't have.
4. Add both as repository secrets. `gh` asks for each value, so it stays out
   of your shell history:

   ```sh
   gh secret set SUPABASE_DB_URL
   gh secret set BACKUP_AGE_PUBLIC_KEY
   ```

5. Run Actions, Backup, Run workflow once. The run summary says
   "Restore check passed" when the dump restored with the same row counts.

GitHub turns off scheduled workflows in a public repository after 60 days
without any activity in it. A push or a merged pull request resets that.

### 10. Required checks on `main`

In Settings, Branches, the rule for `main` requires: `hygiene`, `web`,
`db`, `python (3.14)`, `python (3.15)`, `retrieval` and `e2e`.

`retrieval` runs the search eval and fails when quality drops more than 2
points (for hit@8, or more than one question) below
`services/ingest/evals/baseline.json`.

### 11. The demo shop

The shop in `apps/demo-store` is a website of its own, with its own Vercel
project. It has no settings and no secrets.

1. In the app, create the workspace `Larchwood Outdoor` and add its help
   documents.
2. In Supabase, SQL Editor, run this once. It gives the workspace the demo's own
   share of the AI allowance, and its widget the key that is in the shop's pages.
   No button in the app can do either.

   ```sql
   with shop as (
     select id from public.workspaces where slug = 'larchwood-outdoor'
   ), marked as (
     insert into private.demo_workspaces (workspace_id) select id from shop
     on conflict do nothing
   )
   insert into public.widgets (workspace_id, public_key, bot_name)
   select id, 'wk_928df5ad05dad1d7ea84552409d973c2', 'Larchwood helper' from shop
   on conflict (workspace_id) do update set public_key = excluded.public_key
   returning workspace_id;
   ```

   One row has to come back. No row means that the slug (the part of the address
   after `/app/`) is a different one.
3. In Vercel, import the same GitHub repo again. Project name:
   `larchwood-outdoor`. Root directory: `apps/demo-store`. Deploy.
4. On the Widget page, add the shop's address to the websites, save three starter
   questions, get their answers, and switch the widget on.
5. Add the shop to the daily health check:
   `gh variable set DEMO_SHOP_URL --body https://<the shop's address>`
6. In the `citedesk-ai` project, Firewall, add the one free rate rule: requests
   whose path doesn't start with `/_next/static`, 300 in 10 minutes per IP
   address, then 429.

## Restoring a backup

Backups hold the database rows of the `auth`, `public` and `private`
schemas, plus roles and a copy of the schema. They don't hold uploaded
files, Storage's own tables or the Vault secrets.

1. Download the newest artifact from Actions, Backup, and unzip it.
2. Decrypt and unpack it. Post-quantum keys need age 1.3 or newer
   (`winget install FiloSottile.age` gives a current one):

   ```sh
   age --decrypt -i citedesk-backup-key.txt -o backup.tar.gz citedesk-db-<time>.tar.gz.age
   tar -xzf backup.tar.gz
   ```

3. Make a new Supabase project, link it and push the migrations
   (`pnpm exec supabase link`, then `pnpm exec supabase db push --remote`). This
   builds the schema, the Storage and Realtime policies and the Cron job.
4. Load the roles and the rows in one transaction, with the new project's
   session pooler connection string:

   ```sh
   psql "<connection string>" --single-transaction -v ON_ERROR_STOP=1 -f roles.sql -f data.sql
   ```

   This is the same restore the nightly workflow runs into a fresh local
   database before it uploads each backup.
5. Point everything at the new project: redo steps 1 to 8 above, skipping
   what already exists (the Vercel projects), and update `SUPABASE_DB_URL`
   (step 9.4).
6. Everyone signs in again: the new project issues new login tokens.
   Documents keep their records, but their files are gone. Upload them
   again, or delete them.
