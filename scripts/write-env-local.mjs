// Creates .env.local from .env.example and fills in the publishable key of
// the local Supabase stack, so nobody has to copy keys by hand.
//
//   node scripts/write-env-local.mjs           (keeps an existing .env.local)
//   node scripts/write-env-local.mjs --force   (replaces it)
//
// It only ever writes local development values. The key is never printed.

import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const force = process.argv.includes("--force");

if (existsSync(".env.local") && !force) {
  console.log(".env.local already exists, leaving it alone. Use --force to replace it.");
  process.exit(0);
}

// A fixed command with no user input, so running it through the shell is safe.
const statusOutput = execSync("pnpm exec supabase status -o json", {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
});
// The CLI can print notes before the JSON, so start at the first brace.
const status = JSON.parse(statusOutput.slice(statusOutput.indexOf("{")));
const key = status.PUBLISHABLE_KEY;
if (typeof key !== "string" || !key.startsWith("sb_publishable_")) {
  console.error("Could not read the publishable key. Is local Supabase running? Try: pnpm exec supabase start");
  process.exit(1);
}

const example = readFileSync(".env.example", "utf8");
const filled = example.replace(
  /^NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=.*$/m,
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${key}`,
);
writeFileSync(".env.local", filled);
console.log("Wrote .env.local with the local Supabase publishable key.");
