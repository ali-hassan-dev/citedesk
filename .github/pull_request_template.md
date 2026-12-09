## What changed

<!-- One or two sentences. What does this pull request do? -->

## Why

<!-- The problem it solves or the stage goal it moves forward. -->

## How I tested it

- [ ] `pnpm lint` and `pnpm typecheck`
- [ ] Unit tests: `pnpm test`
- [ ] Database tests: `pnpm exec supabase test db`
- [ ] End-to-end tests: `pnpm test:e2e`
- [ ] Clicked through the change in the browser

## Screenshots

<!-- For anything visible in the app. Delete this section if nothing changed on screen. -->

## Checklist

- [ ] New tables have RLS on, a `workspace_id` index and `to authenticated` policies
- [ ] Server Actions check membership and role before writing
- [ ] No secrets, real customer data or long dashes
- [ ] `.env.example` lists any new environment variable
