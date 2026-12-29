import path from "node:path";
import nextEnv from "@next/env";
import { defineConfig, devices } from "@playwright/test";

// Same settings file as the app: .env.local at the repo root.
nextEnv.loadEnvConfig(path.resolve(import.meta.dirname, "../.."));

const baseURL = "http://localhost:3000";
const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./e2e",
  // The tests share one test inbox, so they run one at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // Safari's engine, for what visitors use. The dashboard's tests don't need it.
    { name: "webkit", use: { ...devices["Desktop Safari"] }, testMatch: "widget.spec.ts", grep: /@webkit/ },
  ],
  webServer: [
    {
      // CI tests the production build; locally we reuse a running dev server.
      command: isCI ? "pnpm start" : "pnpm dev",
      url: baseURL,
      reuseExistingServer: !isCI,
      timeout: 120_000,
      // Answer with the made-up model below, never with Cloudflare. A dev
      // server you started yourself doesn't get these settings, so stop it
      // before you run the chat tests.
      env: {
        CHAT_API_BASE_URL: "http://127.0.0.1:4020/v1",
        CLOUDFLARE_ACCOUNT_ID: "test",
        CLOUDFLARE_API_TOKEN: "test",
        CHAT_MODEL: "",
        ANTHROPIC_API_KEY: "",
      },
    },
    {
      command: "node e2e/fake-model.mjs",
      url: "http://127.0.0.1:4020/healthz",
      reuseExistingServer: !isCI,
      timeout: 20_000,
    },
    {
      // The ingest service, so uploads really get checked. Its settings
      // (including the Supabase secret key) stay in services/ingest/.env.
      command: "uv run --directory ../../services/ingest --env-file .env uvicorn ingest.main:app --host 0.0.0.0 --port 8001",
      url: "http://127.0.0.1:8001/healthz",
      reuseExistingServer: !isCI,
      timeout: 120_000,
    },
  ],
});
