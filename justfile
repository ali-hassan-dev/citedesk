# CiteDesk shortcuts. Run `just` to see this list.
# Works on Windows, macOS and Linux. Each line runs as its own command.

set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

# Show the available recipes
default:
    @just --list

# Install packages, Python and the test browsers, start local Supabase, write local keys
setup:
    pnpm install
    pnpm --filter @citedesk/web exec playwright install chromium webkit
    uv python install 3.14
    uv sync --directory services/ingest
    uv run --directory services/ingest python -m ingest.model_files
    pnpm exec supabase start
    node scripts/write-env-local.mjs
    node scripts/write-local-vault.mjs

# Start local Supabase, the web app (http://localhost:3000) and the ingest service (http://127.0.0.1:8001)
dev:
    pnpm exec supabase start
    node scripts/write-local-vault.mjs
    node scripts/dev.mjs

# Run every test suite: lint, types, unit, database, end to end
test:
    pnpm check:dashes
    pnpm check:secrets
    pnpm check:uv
    pnpm lint
    pnpm typecheck
    pnpm test
    just test-python
    pnpm exec supabase test db
    just test-integration
    pnpm test:e2e

# Lint, type-check and unit test the ingest service (coverage must stay at 85% or more)
test-python:
    uv run --directory services/ingest ruff check .
    uv run --directory services/ingest ruff format --check .
    uv run --directory services/ingest mypy
    uv run --directory services/ingest pytest --cov

# Run the ingest service's tests against local Supabase
test-integration:
    uv run --directory services/ingest --env-file .env pytest -m integration

# Run only the database (pgTAP) tests
test-db:
    pnpm exec supabase test db

# Measure search quality on the demo help centre and update evals/results/stage-4-retrieval.md
# (needs the local database: `just dev` or `pnpm exec supabase start`)
eval:
    uv run --directory services/ingest python -m ingest.model_files --precision both
    uv run --directory services/ingest python -m evals.run --check --results evals/results/stage-4-retrieval.md

# Ask a real chat model the test questions and grade its answers (needs a Cloudflare key, see apps/web/evals/README.md)
eval-answers:
    pnpm --filter @citedesk/web eval:answers

# Write evals/results/stage-4.md from the saved answers
eval-report:
    pnpm --filter @citedesk/web eval:report

# Rebuild the local database from the migrations and load the seed data
seed:
    pnpm exec supabase db reset
    node scripts/write-local-vault.mjs

# Regenerate the TypeScript types from the local database schema
types:
    pnpm db:types

# Stop local Supabase
stop:
    pnpm exec supabase stop
