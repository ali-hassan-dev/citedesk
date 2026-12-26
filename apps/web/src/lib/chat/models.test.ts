import { afterEach, describe, expect, it, vi } from "vitest";
import { GEMMA, HAIKU, MISTRAL, chooseModels, costOf, neuronsToReserve } from "./models";

afterEach(() => vi.restoreAllMocks());

describe("chooseModels", () => {
  it("uses Gemma with Mistral behind it by default, and never Claude", () => {
    expect(chooseModels(undefined)).toEqual([GEMMA, MISTRAL]);
  });
  it("puts the chosen model first, with a free backup", () => {
    expect(chooseModels(MISTRAL.id)).toEqual([MISTRAL, GEMMA]);
    expect(chooseModels(HAIKU.id)).toEqual([HAIKU, GEMMA]);
  });
  it("falls back to the default for an unknown name, and says so in the log", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(chooseModels("gpt-9")).toEqual([GEMMA, MISTRAL]);
    expect(log).toHaveBeenCalledOnce();
  });
});

describe("costOf", () => {
  it("counts neurons for Cloudflare and dollars for Claude", () => {
    const use = { input: 1_000_000, output: 100_000, thinking: 0 };
    expect(costOf(MISTRAL, use).neurons).toBeCloseTo(31_909 + 5045.5);
    expect(costOf(MISTRAL, use).usd).toBeCloseTo(0.4065);
    expect(costOf(HAIKU, use).neurons).toBe(0);
    expect(costOf(HAIKU, use).usd).toBeCloseTo(0.15);
  });
});

describe("neuronsToReserve", () => {
  it("is enough for a long question, and depends on the model's price", () => {
    expect(neuronsToReserve(GEMMA)).toBe(73);
    expect(neuronsToReserve(MISTRAL)).toBe(226);
    // Claude isn't paid in neurons.
    expect(neuronsToReserve(HAIKU)).toBe(0);
  });
});
