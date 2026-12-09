# CiteDesk shortcuts. Run `just` to see this list.
# Works on Windows, macOS and Linux. Each line runs as its own command.

set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

# Show the available recipes
default:
    @just --list

# Install packages and the test browser, start local Supabase
setup:
    pnpm install
    pnpm --filter @citedesk/web exec playwright install chromium
    pnpm exec supabase start
    node scripts/write-env-local.mjs

# Start local Supabase and the web app on http://localhost:3000
dev:
    pnpm exec supabase start
    pnpm dev

# Run every test suite: lint, types, unit, database, end to end
test:
    pnpm check:dashes
    pnpm lint
    pnpm typecheck
    pnpm test
    pnpm exec supabase test db
    pnpm test:e2e

# Run only the database (pgTAP) tests
test-db:
    pnpm exec supabase test db

# Answer-quality evals (they arrive in Stage 3)
eval:
    @echo "The eval suite arrives in Stage 3."

# Rebuild the local database from the migrations and load the seed data
seed:
    pnpm exec supabase db reset

# Regenerate the TypeScript types from the local database schema
types:
    pnpm db:types

# Stop local Supabase
stop:
    pnpm exec supabase stop
