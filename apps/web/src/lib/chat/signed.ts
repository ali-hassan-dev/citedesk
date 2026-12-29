import "server-only";
import { randomUUID } from "node:crypto";
import type { PostgrestError } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env.server";
import { signRequest } from "@/lib/ingest/doorbell";
import type { createClient } from "@/lib/supabase/server";
import type { AnswerResult } from "./answer";

// The three database functions that write chats. They run as the signed-in
// person, who could also call them by hand, so they only trust text that this
// server signed with CHAT_SIGNING_SECRET. The signatures stay on the server:
// the browser never sees one.

type Supabase = Awaited<ReturnType<typeof createClient>>;
type SignedFunction = "chat_begin" | "chat_reserve" | "chat_finish";

/** The database's code for "this answer was already saved". */
const ALREADY_SAVED = "55000";
const ATTEMPTS = 2;

/** Without the secret no question can start, so the route checks this first. */
export const chatIsSetUp = () => Boolean(serverEnv().CHAT_SIGNING_SECRET);

/** The function's name and an id are signed too, so a signature fits one call only. */
export function signCall(functionName: string, id: string, payload: string) {
  const secret = serverEnv().CHAT_SIGNING_SECRET;
  if (!secret) throw new Error("CHAT_SIGNING_SECRET is not set. See docs/setup.md.");
  const headers = signRequest(secret, `${functionName}:${id}`, new Date(), payload);
  return {
    p_timestamp: Number(headers["webhook-timestamp"]),
    p_payload: payload,
    p_signature: headers["webhook-signature"]!,
  };
}

const signedArguments = (name: SignedFunction, messageId: string, payload: string) => ({
  p_message_id: messageId,
  ...signCall(name, messageId, payload),
});

export type NewQuestion = {
  userId: string;
  workspaceId: string;
  /** Null starts a new chat. */
  conversationId: string | null;
  question: string;
  /** Neurons to hold back from today's budget until the answer is saved. */
  reserve: number;
};

type Begun = { answerId: string; chatId: string; outcome: "go" | "budget" };

/** Checks every limit, reserves part of today's budget and saves the question. */
export async function beginQuestion(
  supabase: Supabase,
  { userId, workspaceId, conversationId, question, reserve }: NewQuestion,
): Promise<{ data: Begun; error: null } | { data: null; error: PostgrestError }> {
  const answerId = randomUUID();
  const payload = JSON.stringify({
    user_id: userId,
    workspace_id: workspaceId,
    conversation_id: conversationId,
    question,
    reserve,
  });
  const { data, error } = await supabase.rpc("chat_begin", signedArguments("chat_begin", answerId, payload)).single();
  if (error) return { data: null, error };
  return { data: { answerId, chatId: data.conversation_id, outcome: data.outcome as Begun["outcome"] }, error: null };
}

/** Raises what a question has reserved to this total. False when today's budget has no room for it. */
export async function reserveNeurons(supabase: Supabase, answerId: string, neurons: number): Promise<boolean> {
  const payload = JSON.stringify({ reserve: neurons });
  const { data, error } = await supabase.rpc("chat_reserve", signedArguments("chat_reserve", answerId, payload));
  if (error) throw error;
  return data;
}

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
    neurons: rounded(result.neurons, 3),
    cost_usd: rounded(result.costUsd, 8),
    first_word_ms: result.firstWordMs,
    total_ms: result.totalMs,
    best_similarity: rounded(result.bestSimilarity, 4),
  });
}

/** Saves a finished answer and what it really used. */
export function saveAnswer(supabase: Supabase, messageId: string, result: AnswerResult): Promise<boolean> {
  const payload = answerPayload(result);
  return saveWithRetry(async () => supabase.rpc("chat_finish", signedArguments("chat_finish", messageId, payload)));
}

/** Tries twice, because an answer that isn't saved is lost. */
export async function saveWithRetry(save: () => Promise<{ error: { code: string } | null }>): Promise<boolean> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const { error } = await save();
    // On a second attempt this means the first one did arrive.
    if (!error || (attempt > 1 && error.code === ALREADY_SAVED)) return true;
    console.error(`[chat] Could not save an answer (attempt ${attempt}, code ${error.code || "none"}).`);
  }
  return false;
}
