import { expect, it } from "vitest";
import { loadRuns, writeReport } from "./report";

it("writes results/stage-4.md from the saved runs", () => {
  const runs = loadRuns();
  expect(runs.length).toBeGreaterThan(0);
  console.log(writeReport(runs));
});
