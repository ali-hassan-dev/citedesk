// Every chat model CiteDesk can use. This is the one file to change when a
// model is added, retired or gets a new price. It imports nothing, so the
// daily health check (scripts/check-chat-models.mjs) can read it as well.

export type ChatModel = {
  /** The provider's own name for the model. Saved with every answer. */
  id: string;
  label: string;
  provider: "cloudflare" | "anthropic";
  /** Cloudflare counts use in "neurons". 10,000 a day are free. */
  neuronsPerMillionTokens: { input: number; output: number };
  /** List price in US dollars. On Cloudflare's free plan nothing is billed. */
  usdPerMillionTokens: { input: number; output: number };
};

/** Cloudflare's price for 1,000 neurons above the free ones, on its paid plan. */
const USD_PER_NEURON = 0.011 / 1000;

function cloudflare(id: string, label: string, input: number, output: number): ChatModel {
  return {
    id,
    label,
    provider: "cloudflare",
    neuronsPerMillionTokens: { input, output },
    usdPerMillionTokens: { input: input * USD_PER_NEURON, output: output * USD_PER_NEURON },
  };
}

// Prices from developers.cloudflare.com/workers-ai/platform/pricing, 2026-12-26.
export const GEMMA = cloudflare("@cf/google/gemma-4-26b-a4b-it", "Gemma 4 26B", 9091, 27273);
export const GLM = cloudflare("@cf/zai-org/glm-4.7-flash", "GLM-4.7-Flash", 5500, 36400);

// Off unless CHAT_MODEL names it. It costs money: calls go to a prepaid
// Anthropic key, and the customer's text goes to Anthropic, not Cloudflare.
export const HAIKU: ChatModel = {
  id: "claude-haiku-5-5",
  label: "Claude Haiku 5.5",
  provider: "anthropic",
  neuronsPerMillionTokens: { input: 0, output: 0 },
  usdPerMillionTokens: { input: 0.1, output: 0.5 },
};

export const CHAT_MODELS: readonly ChatModel[] = [GEMMA, GLM, HAIKU];

/** The model that answers, then the one that steps in when it fails. */
export const DEFAULT_MODELS: readonly ChatModel[] = [GEMMA, GLM];

/**
 * The models to try, in order. CHAT_MODEL can name another first choice. The
 * backup is always a free Cloudflare model, so a failure never starts to cost
 * money or sends text to a company nobody chose.
 */
export function chooseModels(chosenId: string | undefined): readonly ChatModel[] {
  if (!chosenId) return DEFAULT_MODELS;
  const chosen = CHAT_MODELS.find((model) => model.id === chosenId);
  if (!chosen) {
    console.error(`[chat] CHAT_MODEL is "${chosenId}", which is not in lib/chat/models.ts. Using the default.`);
    return DEFAULT_MODELS;
  }
  const backup = DEFAULT_MODELS.find((model) => model.id !== chosen.id);
  return backup ? [chosen, backup] : [chosen];
}

export type TokenUse = {
  input: number;
  /** Everything the model wrote, thinking included. */
  output: number;
  /** The part of output spent on thinking. */
  thinking: number;
};

export function costOf(model: ChatModel, use: TokenUse): { neurons: number; usd: number } {
  const perMillion = (price: { input: number; output: number }) =>
    (use.input * price.input + use.output * price.output) / 1_000_000;
  return { neurons: perMillion(model.neuronsPerMillionTokens), usd: perMillion(model.usdPerMillionTokens) };
}
