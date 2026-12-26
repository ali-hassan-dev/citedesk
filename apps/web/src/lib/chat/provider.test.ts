import { afterEach, describe, expect, it, vi } from "vitest";
import { generateText } from "ai";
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
