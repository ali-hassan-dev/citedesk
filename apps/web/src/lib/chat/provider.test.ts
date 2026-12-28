import { readFileSync } from "node:fs";
import path from "node:path";
import { generateText, streamText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChatModel, GEMMA, MISTRAL } from "./models";
import { readyModel } from "./provider";

const SETTINGS = { cloudflareToken: "test-token", baseUrl: "https://models.example.test/v1" };

afterEach(() => vi.unstubAllGlobals());

/** What we really send to Cloudflare for this model. */
async function requestFor(info: ChatModel): Promise<Record<string, unknown>> {
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  const reply = { id: "1", created: 0, model: info.id, choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage };
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(reply));
  vi.stubGlobal("fetch", fetch);
  const ready = readyModel(info, SETTINGS, false)!;
  await generateText({ model: ready.model, prompt: "Hi", maxOutputTokens: 5, providerOptions: ready.providerOptions });
  return JSON.parse(String(fetch.mock.calls[0]![1]!.body)) as Record<string, unknown>;
}

describe("the request to Cloudflare", () => {
  it("tells a model that can think not to", async () => {
    expect(await requestFor(GEMMA)).toMatchObject({
      chat_template_kwargs: { enable_thinking: false },
      max_completion_tokens: 5,
    });
  });

  it("leaves the setting out for Mistral, which answers it with an error", async () => {
    expect(await requestFor(MISTRAL)).not.toHaveProperty("chat_template_kwargs");
  });
});

describe("Mistral's stream", () => {
  // What Cloudflare really sent on 28 December 2026, saved as it came. Mistral
  // was asked to repeat this text.
  const TEXT = "SOURCES: 2, 4\nA refund of $1,204.50 takes 5 to 10 days, and orders before 20:30 leave today [2].";
  const recording = readFileSync(path.join(import.meta.dirname, "fixtures", "mistral-stream.txt"));

  /** Answers with the recording, cut into pieces of this many bytes, the way a network does. */
  async function replay(bytes: number) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < recording.length; at += bytes) controller.enqueue(recording.subarray(at, at + bytes));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", async () => new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const ready = readyModel(MISTRAL, SETTINGS, false)!;
    const result = streamText({ model: ready.model, prompt: "Hi", maxRetries: 0, onError: () => {} });
    return { text: await result.text, usage: await result.totalUsage, finishReason: await result.finishReason };
  }

  it("sends numbers without quotes, which the AI SDK would refuse", () => {
    expect(recording.toString()).toMatch(/"content":\d/);
  });

  it.each([1, 7, 100, 1_000_000])("is read without losing a digit, in pieces of %i bytes", async (bytes) => {
    const { text, usage, finishReason } = await replay(bytes);
    expect(text).toBe(TEXT);
    expect(finishReason).toBe("stop");
    // The budget needs these.
    expect(usage.inputTokens).toBeGreaterThan(0);
    expect(usage.outputTokens).toBeGreaterThan(0);
  });
});
