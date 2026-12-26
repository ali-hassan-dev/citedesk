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
  /** Whether the model can think before it answers, so that it has to be told not to. */
  canThink: boolean;
};

/** Cloudflare's price for 1,000 neurons above the free ones, on its paid plan. */
const USD_PER_NEURON = 0.011 / 1000;

function cloudflare(id: string, label: string, input: number, output: number, canThink: boolean): ChatModel {
  return {
    id,
    label,
    provider: "cloudflare",
    neuronsPerMillionTokens: { input, output },
    usdPerMillionTokens: { input: input * USD_PER_NEURON, output: output * USD_PER_NEURON },
    canThink,
  };
}

// Prices from developers.cloudflare.com/workers-ai/platform/pricing, 2026-12-26.
export const GEMMA = cloudflare("@cf/google/gemma-4-26b-a4b-it", "Gemma 4 26B", 9091, 27273, true);
export const MISTRAL = cloudflare("@cf/mistralai/mistral-small-3.1-24b-instruct", "Mistral Small 3.1", 31909, 50455, false);

// Off unless CHAT_MODEL names it. It costs money: calls go to a prepaid
// Anthropic key, and the customer's text goes to Anthropic, not Cloudflare.
export const HAIKU: ChatModel = {
  id: "claude-haiku-5-5",
  label: "Claude Haiku 5.5",
  provider: "anthropic",
  neuronsPerMillionTokens: { input: 0, output: 0 },
  usdPerMillionTokens: { input: 0.1, output: 0.5 },
  canThink: true,
};

export const CHAT_MODELS: readonly ChatModel[] = [GEMMA, MISTRAL, HAIKU];

/** The model that answers, then the one that steps in when it fails. */
export const DEFAULT_MODELS: readonly ChatModel[] = [GEMMA, MISTRAL];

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

/**
 * The most tokens one call can use. Input: 8 sections of at most 450 tokens,
 * their titles, the instructions and the question, with room to spare. For a
 * rewrite: the last 6 messages, cut to 500 characters each.
 */
export const CALL_LIMITS = {
  answer: { input: 5000, output: 500 },
  rewrite: { input: 1100, output: 120 },
};

/** The most one call can cost. */
export function largestCall(model: ChatModel, call: keyof typeof CALL_LIMITS): { neurons: number; usd: number } {
  return costOf(model, { ...CALL_LIMITS[call], thinking: 0 });
}

/** What a question reserves before its model is called: a rewrite and an answer, both at their largest. */
export function neuronsToReserve(model: ChatModel): number {
  return Math.ceil(largestCall(model, "rewrite").neurons + largestCall(model, "answer").neurons);
}
