import { Webhook } from "standardwebhooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnswerResult } from "./answer";
import { beginQuestion, reserveNeurons, saveAnswer } from "./signed";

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

/** Checks a signature the way the database does. Throws when it doesn't fit. */
function verify(name: string, args: Args) {
  return new Webhook(SECRET).verify(args.p_payload, {
    "webhook-id": `${name}:${args.p_message_id}`,
    "webhook-timestamp": String(args.p_timestamp),
    "webhook-signature": args.p_signature,
  });
}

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
    const payload = verify("chat_finish", args);
    expect(payload).toMatchObject({ status: "answered", neurons: 11.818, cost_usd: 0.00013, best_similarity: 0.8123 });
    expect(payload).not.toHaveProperty("unknownFigures");
    expect(() => verify("chat_finish", { ...args, p_message_id: "another" })).toThrow();
    expect(() => verify("chat_begin", args)).toThrow();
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

  it("calls nothing without the signing secret", async () => {
    vi.stubEnv("CHAT_SIGNING_SECRET", "");
    const { rpc, supabase } = client();
    await expect(saveAnswer(supabase, MESSAGE_ID, RESULT)).rejects.toThrow("CHAT_SIGNING_SECRET");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("beginQuestion", () => {
  const QUESTION = { userId: "user-1", workspaceId: "workspace-1", conversationId: null, question: "Hello?", reserve: 73 };

  function begin(reply: { data: unknown; error: unknown }) {
    const rpc = vi.fn<(name: string, args: Args) => { single: () => Promise<typeof reply> }>(() => ({ single: async () => reply }));
    return { rpc, run: () => beginQuestion({ rpc } as unknown as Client, QUESTION) };
  }

  it("signs who asks what, where, and how much to reserve, with a new id each time", async () => {
    const { rpc, run } = begin({ data: { conversation_id: "chat-1", outcome: "go" }, error: null });
    const { data } = await run();
    await run();
    const [first, second] = rpc.mock.calls.map(([name, args]) => ({ name, args, payload: verify("chat_begin", args) }));
    expect(first).toMatchObject({
      name: "chat_begin",
      payload: { user_id: "user-1", workspace_id: "workspace-1", conversation_id: null, question: "Hello?", reserve: 73 },
    });
    expect(data).toEqual({ answerId: first!.args.p_message_id, chatId: "chat-1", outcome: "go" });
    expect(second!.args.p_message_id).not.toBe(first!.args.p_message_id);
  });

  it("passes the database's refusal on", async () => {
    const error = { code: "P0001", message: "You can ask 20 questions an hour. Try again later." };
    expect(await begin({ data: null, error }).run()).toEqual({ data: null, error });
  });
});

describe("reserveNeurons", () => {
  it("signs the new total and returns whether there is room", async () => {
    const rpc = vi.fn<(name: string, args: Args) => Promise<{ data: boolean; error: null }>>(async () => ({ data: false, error: null }));
    expect(await reserveNeurons({ rpc } as unknown as Client, MESSAGE_ID, 226)).toBe(false);
    const [name, args] = rpc.mock.calls[0]!;
    expect(name).toBe("chat_reserve");
    expect(verify("chat_reserve", args)).toEqual({ reserve: 226 });
  });
});
