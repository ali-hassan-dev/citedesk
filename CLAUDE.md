# CiteDesk: rules for working in this repo

CiteDesk is a multi-tenant AI support agent: businesses upload help docs, and a
chat widget answers their customers with citations, refuses when unsure, and
hands off to humans. The project is built in 10 stages (see README.md).

## How we work

- Before each stage, write a short plan (files, tables, the main decision and
  its trade-off) in plain, beginner-friendly words, and wait for approval.
- Explain every major decision in plain words. The owner must be able to walk
  a client through any part of the code.
- After each stage, report the commits, test counts per suite, and anything
  the owner has to do by hand (API keys, dashboards, settings).

## Git

- One branch per stage (`stage-N-short-name`), merged into `main` by pull
  request with a merge commit (never squash), only when CI is green.
- Small, real commits made on the day the work happens. Never backdate or
  rewrite published history.
- Conventional Commits, one line saying what changed and why:
  `feat:`, `fix:`, `test:`, `docs:`, `chore:`, `ci:`.
- Every commit is signed. Author: Ali Hassan.

## Writing (code comments, README, UI text)

- No em dashes or en dashes anywhere. `pnpm check:dashes` enforces this in CI.
- Plain, confident, human wording. No marketing fluff.
- No unverifiable claims. Every number in the README comes from a test run or
  the Usage page.
- Don't mention employers, their internal systems, or client projects.

## Security rules (enforced by pgTAP guard tests)

- Every table in `public` has RLS on. Every table holding workspace data has a
  `workspace_id` column with an index that starts with it.
- Policies are written `to authenticated` and call helpers through a
  sub-select: `workspace_id in (select private.my_workspace_ids())`.
- Security definer functions use `set search_path = ''`, name every object
  with its schema, and grant execute to `authenticated` only.
- Functions for the ingest service are named `ingest_*`, run as security
  invoker with `set search_path = ''`, and only `service_role` may execute
  them. Users never call them.
- Website visitors reach the database only through our web server and the
  functions named one by one in `010-guards.test.sql`. Those are security
  definer, only `anon` may execute them, and each starts with
  `private.check_chat_signature`. What they act on (workspace, visitor, chat)
  comes from the signed text, never from the caller. `search_chunks` is never
  opened to `anon`: it skips its membership check when nobody is signed in.
- Server code checks membership and role before every write
  (`requireMembership`). RLS is never the only check.

## Stack and versions

- Node 26 (`.node-version`, `engines`), pnpm pinned in `packageManager`.
- Next.js 16.5.x App Router, TypeScript 6.0 strict, Tailwind CSS 4.
  Read `apps/web/AGENTS.md` and the guides in
  `apps/web/node_modules/next/dist/docs/` before writing Next.js code.
- Supabase (Postgres, Auth, Storage, Realtime). The CLI is a dev dependency:
  run it with `pnpm exec supabase`.
- Python 3.14 for services (from Stage 2), CI also tests 3.15.
- uv: CI's `setup-uv` steps use the same version as the image in
  `services/ingest/Dockerfile` (`pnpm check:uv` compares them). When
  Dependabot bumps one, update the other in the same pull request.
- Licences of dependencies:
  - Allowed: MIT, MIT-0, BSD, 0BSD, Apache 2.0, ISC, Zlib, BlueOak-1.0.0, PSF,
    CC0 and CC-BY-4.0 (data only).
  - Allowed for unmodified dependencies only: MPL-2.0.
  - Never allowed: GPL, LGPL, AGPL, SSPL, BUSL or non-commercial licences
    (for example, no PyMuPDF).
  - CI enforces this (`pnpm check:licences`, and pip-licenses in the python
    job). A licence not named here fails until it is reviewed and recorded,
    package by package, in `scripts/check-licences.mjs`.

## Commands

See `justfile`: `just setup`, `just dev`, `just test`, `just seed`.
