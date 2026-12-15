// Fails if the Supabase secret key, or anything that looks like one, appears
// in the web app's files. Only the ingest service may hold that key.
//
// Usage: node scripts/check-web-secrets.mjs

import { spawnSync } from "node:child_process";

const result = spawnSync("git", ["grep", "-n", "-I", "-E", "SUPABASE_SECRET_KEY|sb_secret_", "--", "apps/web"], {
  encoding: "utf8",
});

if (result.status === 0) {
  console.error("The web app must never hold the Supabase secret key. Found:\n");
  console.error(result.stdout);
  process.exit(1);
}
if (result.status !== 1) {
  console.error(result.stderr || "git grep failed.");
  process.exit(result.status ?? 2);
}
console.log("No Supabase secret keys in apps/web.");
