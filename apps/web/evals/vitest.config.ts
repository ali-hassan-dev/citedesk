import path from "node:path";
import nextEnv from "@next/env";
import { defineConfig } from "vitest/config";

// Runs the answer test, which is not part of `pnpm test`: it needs a real key.
const web = path.resolve(import.meta.dirname, "..");
nextEnv.loadEnvConfig(path.resolve(web, "../.."));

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
