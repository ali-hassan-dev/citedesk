// Stores the ingest service address and signing secret in the local
// database's Vault, so the once-a-minute Cron sweep can reach the service
// running on your computer. Run it after `supabase start` or `supabase db
// reset` (a reset empties Vault). `just setup`, `just dev` and `just seed`
// already do.
//
// Containers reach your computer at host.docker.internal. Docker Desktop on
// Windows and macOS provides that name; plain Docker on Linux may not. Without
// it the doorbell still works and only the Cron safety net stays quiet.
//
// The secret goes to psql on standard input, never on the command line.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const SERVICE_URL = "http://host.docker.internal:8001";

if (!existsSync(".env.local")) {
  console.error("No .env.local yet. Run: node scripts/write-env-local.mjs");
  process.exit(1);
}

const secret = readFileSync(".env.local", "utf8").match(/^INGEST_SIGNING_SECRET=(whsec_\S+)$/m)?.[1];
if (!secret) {
  console.error("INGEST_SIGNING_SECRET is missing from .env.local. Run: node scripts/write-env-local.mjs");
  process.exit(1);
}

const projectId = readFileSync("supabase/config.jsonc", "utf8").match(/"project_id"\s*:\s*"([^"]+)"/)?.[1];
if (!projectId) {
  console.error("Could not read project_id from supabase/config.jsonc.");
  process.exit(1);
}

const literal = (value) => `'${value.replaceAll("'", "''")}'`;
const sql = `
delete from vault.secrets where name in ('ingest_service_url', 'ingest_signing_secret');
select vault.create_secret(${literal(SERVICE_URL)}, 'ingest_service_url', 'Where Cron sends the ingest sweep');
select vault.create_secret(${literal(secret)}, 'ingest_signing_secret', 'Signs the ingest sweep');
`;

execFileSync("docker", ["exec", "-i", `supabase_db_${projectId}`, "psql", "-U", "postgres", "-q", "-v", "ON_ERROR_STOP=1"], {
  input: sql,
  stdio: ["pipe", "ignore", "inherit"],
});

console.log(`Stored the ingest service address (${SERVICE_URL}) and signing secret in local Vault.`);
