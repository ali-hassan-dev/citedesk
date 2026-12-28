// Creates or updates the local environment files, so nobody has to copy keys
// by hand:
//
//   .env.local              the web app: Supabase publishable key, the ingest
//                           service address and the two signing secrets
//   services/ingest/.env    the ingest service: Supabase secret key and the
//                           same signing secret
//
//   node scripts/write-env-local.mjs           (keeps values you already set)
//   node scripts/write-env-local.mjs --force   (starts .env.local again from .env.example)
//
// The Supabase secret key goes only into the service's file, never into
// .env.local, because the web app must never hold it. This script only ever
// writes local development values, and never prints a key.

import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const force = process.argv.includes("--force");

// A fixed command with no user input, so running it through the shell is safe.
const statusOutput = execSync("pnpm exec supabase status -o json", {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
});
// The CLI can print notes before the JSON, so start at the first brace.
const status = JSON.parse(statusOutput.slice(statusOutput.indexOf("{")));
if (!String(status.PUBLISHABLE_KEY).startsWith("sb_publishable_") || !String(status.SECRET_KEY).startsWith("sb_secret_")) {
  console.error("Could not read the local Supabase keys. Is local Supabase running? Try: pnpm exec supabase start");
  process.exit(1);
}

const example = readFileSync(".env.example", "utf8");
let env = existsSync(".env.local") && !force ? readFileSync(".env.local", "utf8") : example;

// Add any setting that is new in .env.example since .env.local was written.
for (const [, name, value] of example.matchAll(/^([A-Z0-9_]+)=(.*)$/gm)) {
  if (!new RegExp(`^${name}=`, "m").test(env)) {
    env = `${env.trimEnd()}\n${name}=${value}\n`;
  }
}

const read = (text, name) => text.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1]?.trim() ?? "";
const fillIfBlank = (name, value) => {
  if (!read(env, name)) env = env.replace(new RegExp(`^${name}=.*$`, "m"), `${name}=${value}`);
};

fillIfBlank("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", status.PUBLISHABLE_KEY);
// Standard Webhooks secrets are "whsec_" followed by base64 bytes.
fillIfBlank("INGEST_SIGNING_SECRET", `whsec_${randomBytes(32).toString("base64")}`);
fillIfBlank("CHAT_SIGNING_SECRET", `whsec_${randomBytes(32).toString("base64")}`);
writeFileSync(".env.local", env);

const serviceEnv = [
  "# Written by scripts/write-env-local.mjs for local development. Ignored by git.",
  `SUPABASE_URL=${status.API_URL}`,
  `SUPABASE_SECRET_KEY=${status.SECRET_KEY}`,
  `INGEST_SIGNING_SECRET=${read(env, "INGEST_SIGNING_SECRET")}`,
  "INGEST_ENV=development",
  "# The end-to-end tests serve a help page here to import. Development only.",
  "INGEST_DEV_PAGE_ORIGIN=http://127.0.0.1:4010",
  "",
].join("\n");
writeFileSync("services/ingest/.env", serviceEnv);

console.log("Wrote .env.local and services/ingest/.env with local Supabase keys and a shared signing secret.");
