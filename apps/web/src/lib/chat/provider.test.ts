import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { generateText, streamText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerQuestion } from "./answer";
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

  it("answers over a real connection when Gemma's server never starts its reply", async () => {
    const asked: string[] = [];
    let hungUp = false;
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const { model } = JSON.parse(body) as { model: string };
      asked.push(model);
      if (model === GEMMA.id) response.on("close", () => (hungUp = true));
      else response.writeHead(200, { "content-type": "text/event-stream" }).end(recording);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const section = (id: number) => ({
      id,
      documentId: "doc-1",
      documentName: "Refunds.md",
      heading: "Refunds",
      content: "A refund of $1,204.50 takes 5 to 10 days. Orders before 20:30 leave the same day.",
      pageStart: null,
      pageEnd: null,
      similarity: 0.8,
      exactMatch: false,
    });
    try {
      const run = answerQuestion({
        question: "How long does a refund take?",
        earlier: [],
        search: async () => ({ sections: [1, 2, 3, 4].map(section), searchedByMeaning: true }),
        models: [GEMMA, MISTRAL].map((info) => readyModel(info, { ...SETTINGS, baseUrl }, false)!),
        patience: 0.1, // 6 seconds become 0.6, and the limit for a whole answer 3
      });
      let step = await run.next();
      while (!step.done) step = await run.next();
      expect(step.value).toMatchObject({ status: "answered", model: MISTRAL.id });
      expect(asked).toEqual([GEMMA.id, MISTRAL.id]);
      expect(step.value.firstWordMs).toBeLessThan(2_000);
      // The call we gave up on is closed, so it doesn't go on in the background.
      await vi.waitFor(() => expect(hungUp).toBe(true));
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
