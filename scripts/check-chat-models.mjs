// Asks every chat model the app relies on for one word, so a model that was
// retired or moved to the paid plan is noticed within a day. The daily Health
// workflow runs it, and a failed run emails the repository owner.
//
//   node scripts/check-chat-models.mjs
//
// It needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, and uses about one
// of the 10,000 free neurons a day.

import { existsSync } from "node:fs";
import { DEFAULT_MODELS } from "../apps/web/src/lib/chat/models.ts";

const ATTEMPTS = 3;
const PAUSE_MS = 10_000;

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
if (!account || !token) {
  console.error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN first. See docs/setup.md.");
  process.exit(1);
}

/** Null when the model answered, otherwise what went wrong. */
async function problemWith(model) {
  try {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: model.id,
        messages: [{ role: "user", content: "Reply with one word: ready" }],
        max_completion_tokens: 20,
        temperature: 0,
        // Mistral can't think, and refuses this setting.
        ...(model.canThink && { chat_template_kwargs: { enable_thinking: false } }),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (!response.ok) return `HTTP ${response.status}: ${text.slice(0, 300)}`;
    const answer = JSON.parse(text).choices?.[0]?.message?.content;
    return answer?.trim() ? null : "it sent an empty answer";
  } catch (error) {
    return error instanceof Error ? error.name : "unknown error";
  }
}

let failed = false;
for (const [index, model] of DEFAULT_MODELS.entries()) {
  const role = index === 0 ? "first choice" : "backup";
  let started = performance.now();
  let problem = await problemWith(model);
  for (let attempt = 2; problem && attempt <= ATTEMPTS; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    started = performance.now();
    problem = await problemWith(model);
  }
  if (!problem) {
    console.log(`${model.label} (${role}) answers, after ${((performance.now() - started) / 1000).toFixed(1)} s.`);
  } else if (/\b3036\b/.test(problem)) {
    // Not the model's fault, and the app has its own message for it.
    console.log(`::warning::Today's free allowance is used up, so ${model.label} could not be checked.`);
  } else {
    failed = true;
    console.log(`::error::${model.label} (${role}) does not answer. ${problem}`);
    console.log(`Change it in apps/web/src/lib/chat/models.ts. Cloudflare's list: developers.cloudflare.com/workers-ai/models`);
  }
}
process.exit(failed ? 1 : 0);
