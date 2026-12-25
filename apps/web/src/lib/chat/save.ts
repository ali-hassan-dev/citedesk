import "server-only";
import { serverEnv } from "@/lib/env.server";
import { signRequest } from "@/lib/ingest/doorbell";
import type { createClient } from "@/lib/supabase/server";
import type { AnswerResult } from "./answer";

// Saves a finished answer. The database function runs as the signed-in
// person, so it only trusts text that this server signed.

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** The database's code for "this answer was already saved". */
const ALREADY_SAVED = "55000";
const ATTEMPTS = 2;

const rounded = (value: number | null, digits: number) => (value === null ? null : Number(value.toFixed(digits)));

/** The exact text that is signed and saved. */
export function answerPayload(result: AnswerResult): string {
  return JSON.stringify({
    status: result.status,
    reason: result.reason,
    content: result.content,
    searched_for: result.searchedFor,
    sources: result.sources,
    model: result.model,
    input_tokens: result.tokens.input,
    output_tokens: result.tokens.output,
    thinking_tokens: result.tokens.thinking,
    // Null means "unknown": the database keeps what was reserved.
    neurons: rounded(result.neurons, 3),
    cost_usd: rounded(result.costUsd, 8),
    first_word_ms: result.firstWordMs,
    total_ms: result.totalMs,
    best_similarity: rounded(result.bestSimilarity, 4),
  });
}

export async function saveAnswer(supabase: Supabase, messageId: string, result: AnswerResult): Promise<boolean> {
  const { CHAT_SIGNING_SECRET: secret } = serverEnv();
  if (!secret) {
    console.error("[chat] CHAT_SIGNING_SECRET is not set, so answers can't be saved. See docs/setup.md.");
    return false;
  }

  const payload = answerPayload(result);
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const headers = signRequest(secret, messageId, new Date(), payload);
    const { error } = await supabase.rpc("chat_finish", {
      p_message_id: messageId,
      p_timestamp: Number(headers["webhook-timestamp"]),
      p_payload: payload,
      p_signature: headers["webhook-signature"]!,
    });
    // On a second attempt this means the first one did arrive.
    if (!error || (attempt > 1 && error.code === ALREADY_SAVED)) return true;
    console.error(`[chat] Could not save an answer (attempt ${attempt}, code ${error.code || "none"}).`);
  }
  return false;
}
