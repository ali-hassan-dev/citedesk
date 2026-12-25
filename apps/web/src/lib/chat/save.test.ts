import { Webhook } from "standardwebhooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnswerResult } from "./answer";
import { saveAnswer } from "./save";

const SECRET = "whsec_Y2l0ZWRlc2sgdW5pdCB0ZXN0Li4uLi4uLi4uLi4uLi4=";
const MESSAGE_ID = "0b0e4a52-6d0e-4d3e-9d55-0d1c9a6f1c11";

const RESULT: AnswerResult = {
  status: "answered",
  reason: null,
  content: "Yes. [1]",
  searchedFor: null,
  sources: [],
  model: "test-model",
  tokens: { input: 1000, output: 100, thinking: 0 },
  neurons: 11.818299999,
  costUsd: 0.000130001299,
  bestSimilarity: 0.81234567,
  firstWordMs: 700,
  totalMs: 1500,
  unknownFigures: ["12"],
};

type Client = Parameters<typeof saveAnswer>[0];
type Args = { p_message_id: string; p_timestamp: number; p_payload: string; p_signature: string };

/** A database client that gives these answers, one per call. */
function client(...errors: ({ code: string } | null)[]) {
  type Rpc = (name: string, args: Args) => Promise<{ error: { code: string } | null }>;
  const rpc = vi.fn<Rpc>(async () => ({ error: errors.shift() ?? null }));
  return { rpc, supabase: { rpc } as unknown as Client };
}

beforeEach(() => {
  vi.stubEnv("CHAT_SIGNING_SECRET", SECRET);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("saveAnswer", () => {
  it("signs the exact text it sends, together with the message id", async () => {
    const { rpc, supabase } = client();
    expect(await saveAnswer(supabase, MESSAGE_ID, RESULT)).toBe(true);
    const [name, args] = rpc.mock.calls[0]!;
    expect(name).toBe("chat_finish");
    const headers = {
      "webhook-id": MESSAGE_ID,
      "webhook-timestamp": String(args.p_timestamp),
      "webhook-signature": args.p_signature,
    };
    const payload = new Webhook(SECRET).verify(args.p_payload, headers);
    expect(payload).toMatchObject({ status: "answered", neurons: 11.818, cost_usd: 0.00013, best_similarity: 0.8123 });
    expect(payload).not.toHaveProperty("unknownFigures");
    expect(() => new Webhook(SECRET).verify(args.p_payload, { ...headers, "webhook-id": "another" })).toThrow();
  });

  it("sends unknown usage as null, so the reservation stays", async () => {
    const { rpc, supabase } = client();
    await saveAnswer(supabase, MESSAGE_ID, { ...RESULT, neurons: null, costUsd: null });
    expect(JSON.parse(rpc.mock.calls[0]![1].p_payload)).toMatchObject({ neurons: null, cost_usd: null });
  });

  it("tries again once, and accepts that the first try did arrive", async () => {
    const { rpc, supabase } = client({ code: "" }, { code: "55000" });
    expect(await saveAnswer(supabase, MESSAGE_ID, RESULT)).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("gives up after two tries", async () => {
    const { rpc, supabase } = client({ code: "42501" }, { code: "42501" }, null);
    expect(await saveAnswer(supabase, MESSAGE_ID, RESULT)).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("saves nothing without the signing secret", async () => {
    vi.stubEnv("CHAT_SIGNING_SECRET", "");
    const { rpc, supabase } = client();
    expect(await saveAnswer(supabase, MESSAGE_ID, RESULT)).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});
