import "server-only";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, type LanguageModel, RetryError, type generateText } from "ai";
import { type ChatModel, chooseModels } from "./models";

// Turns a model from models.ts into something the AI SDK can call. Each
// provider's own habits stay in this file, such as how thinking is switched
// off, or what its errors mean.

export type ReadyModel = {
  info: ChatModel;
  model: LanguageModel;
  providerOptions: NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;
  /** 0 gives the steadiest answers. Claude Haiku 5.5 doesn't accept a value. */
  temperature: number | undefined;
};

export type ProviderSettings = {
  chosenModel?: string | undefined;
  cloudflareAccountId?: string | undefined;
  cloudflareToken?: string | undefined;
  anthropicKey?: string | undefined;
  /** Only tests change this: the address of a made-up model. */
  baseUrl?: string | undefined;
};

/** The models that can be called with these settings, best first. Empty when no key is set. */
export function readyModels(settings: ProviderSettings, options: { thinking?: boolean } = {}): ReadyModel[] {
  return chooseModels(settings.chosenModel).flatMap((info) => readyModel(info, settings, options.thinking ?? false) ?? []);
}

export function readyModel(info: ChatModel, settings: ProviderSettings, thinking: boolean): ReadyModel | null {
  if (info.provider === "anthropic") {
    if (!settings.anthropicKey) return null;
    return {
      info,
      model: createAnthropic({ apiKey: settings.anthropicKey })(info.id),
      providerOptions: { anthropic: { thinking: { type: thinking ? "adaptive" : "disabled" }, effort: "medium" } },
      temperature: undefined,
    };
  }

  const { cloudflareAccountId: account, cloudflareToken: token } = settings;
  if (!token || (!account && !settings.baseUrl)) return null;
  const cloudflare = createOpenAICompatible({
    name: "cloudflare",
    apiKey: token,
    baseURL: settings.baseUrl ?? `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1`,
    // Ask for the token counts at the end of the stream. The budget needs them.
    includeUsage: true,
    // Cloudflare calls the output limit max_completion_tokens. max_tokens is deprecated.
    transformRequestBody: ({ max_tokens, ...body }) => ({ ...body, max_completion_tokens: max_tokens }),
  });
  return {
    info,
    model: cloudflare(info.id),
    // A model that can think does so unless told not to. One that can't refuses the setting.
    providerOptions: info.canThink ? { cloudflare: { chat_template_kwargs: { enable_thinking: thinking } } } : {},
    temperature: 0,
  };
}

/**
 * What a failed call means:
 *   budget   Cloudflare's free allowance for today is used up. The backup
 *            shares it, so there is no point in trying.
 *   switch   This model is gone, overloaded or silent. Try the backup.
 *   stop     Something is wrong with the request or the key. The backup would
 *            fail the same way.
 */
export function judgeFailure(error: unknown): "budget" | "switch" | "stop" {
  if (RetryError.isInstance(error)) return judgeFailure(error.lastError);
  if (!APICallError.isInstance(error)) return "switch"; // a timeout or a broken connection
  const status = error.statusCode;
  if (status === undefined) return "switch";
  const body = error.responseBody ?? "";
  // Cloudflare's own numbers: 3036 daily allowance used, 5007 no such model.
  if (status === 429) return /\b3036\b/.test(body) ? "budget" : "switch";
  if (status === 400) return /\b5007\b/.test(body) ? "switch" : "stop";
  return [403, 404, 408, 410].includes(status) || status >= 500 ? "switch" : "stop";
}

/** A short description for the log. Never the question, the sections or the key. */
export function describeFailure(error: unknown): string {
  if (RetryError.isInstance(error)) return describeFailure(error.lastError);
  if (APICallError.isInstance(error)) return `HTTP ${error.statusCode ?? "none"}`;
  return error instanceof Error ? error.name : "unknown error";
}
