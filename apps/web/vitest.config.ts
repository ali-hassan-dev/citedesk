import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Understand the "@/..." imports from tsconfig.json.
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "evals/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
  },
});
