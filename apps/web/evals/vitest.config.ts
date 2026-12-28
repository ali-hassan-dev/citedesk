import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Runs the answer test, which is not part of `pnpm test`: it needs a real key.
const web = path.resolve(import.meta.dirname, "..");
// Not with @next/env: it leaves out .env.local when tests run.
const envFile = path.resolve(web, "../../.env.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  root: web,
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    include: ["evals/**/*.eval.ts"],
    setupFiles: ["./vitest.setup.ts"],
    testTimeout: 20 * 60_000,
    hookTimeout: 3 * 60_000,
    // Print the summary as it is, without a line per console message.
    disableConsoleIntercept: true,
  },
});
