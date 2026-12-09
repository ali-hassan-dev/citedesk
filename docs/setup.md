# Setup

## Run it on your computer

You need Node 26, pnpm (the version in `package.json`), Docker and
[just](https://github.com/casey/just).

```sh
just setup   # install packages and Chromium, start local Supabase, write .env.local
just dev     # http://localhost:3000
just test    # every test suite
```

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
   `pnpm exec supabase db push`.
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
