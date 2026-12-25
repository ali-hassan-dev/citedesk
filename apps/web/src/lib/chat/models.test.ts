import { afterEach, describe, expect, it, vi } from "vitest";
import { GEMMA, GLM, HAIKU, chooseModels, costOf } from "./models";

afterEach(() => vi.restoreAllMocks());

describe("chooseModels", () => {
  it("uses Gemma with GLM behind it by default, and never Claude", () => {
    expect(chooseModels(undefined)).toEqual([GEMMA, GLM]);
  });
  it("puts the chosen model first, with a free backup", () => {
    expect(chooseModels(GLM.id)).toEqual([GLM, GEMMA]);
    expect(chooseModels(HAIKU.id)).toEqual([HAIKU, GEMMA]);
  });
  it("falls back to the default for an unknown name, and says so in the log", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(chooseModels("gpt-9")).toEqual([GEMMA, GLM]);
    expect(log).toHaveBeenCalledOnce();
  });
});

describe("costOf", () => {
  it("counts neurons for Cloudflare and dollars for Claude", () => {
    const use = { input: 1_000_000, output: 100_000, thinking: 0 };
    expect(costOf(GLM, use).neurons).toBeCloseTo(5500 + 3640);
    expect(costOf(GLM, use).usd).toBeCloseTo(0.10054);
    expect(costOf(HAIKU, use).neurons).toBe(0);
    expect(costOf(HAIKU, use).usd).toBeCloseTo(0.15);
  });
});
