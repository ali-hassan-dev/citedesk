import { AccessDeniedError, requireMembership } from "@/lib/auth/require-membership";
import type { SearchOutcome } from "@/lib/chat/answer";
import { loadEarlier } from "@/lib/chat/conversations";
import { neuronsToReserve } from "@/lib/chat/models";
import { chatModels, limitReply, refusal, sendAnswer, toFoundSection } from "@/lib/chat/respond";
import { beginQuestion, reserveNeurons, saveAnswer } from "@/lib/chat/signed";
import { embedQuestion, toVectorText } from "@/lib/ingest/embed";
import { SECTIONS_READ } from "@/lib/search/results";
import { isFriendlyDatabaseError } from "@/lib/server-actions";
import { chatRequestSchema, firstError } from "@/lib/validation";

// One question in the Playground. The browser sends the chat's id and the new
// message, nothing else: earlier messages come from the database, where
// nobody can edit them.

/** Seconds. The slowest path (two rewrites, two silent models) stays under it. */
export const maxDuration = 90;

export async function POST(request: Request): Promise<Response> {
  const startedAt = performance.now();
  const parsed = chatRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refusal(firstError(parsed.error), 400);
  const { workspaceId, conversationId, question } = parsed.data;

  try {
    const { supabase, user } = await requireMembership(workspaceId);
    const models = chatModels();
    if (!models) return refusal("The chat isn't set up yet.", 503);

    // Checks every limit, reserves part of today's budget, saves the question.
    const reserve = neuronsToReserve(models[0].info);
    const { data, error } = await beginQuestion(supabase, { userId: user.id, workspaceId, conversationId, question, reserve });
    if (isFriendlyDatabaseError(error)) return limitReply(error);
    if (error) throw error;
    const { chatId, answerId, outcome } = data;

    const search = async (text: string): Promise<SearchOutcome> => {
      const embedded = await embedQuestion(text);
      const found = await supabase.rpc("search_chunks", {
        p_workspace_id: workspaceId,
        p_query_embedding: embedded ? toVectorText(embedded.embedding) : null,
        p_query_text: text,
        p_k: SECTIONS_READ,
      });
      if (found.error) throw found.error;
      const searchedByMeaning = embedded !== null;
      return { searchedByMeaning, sections: found.data.map((row) => toFoundSection(row, searchedByMeaning)) };
    };

    return sendAnswer({
      answerId,
      chatId,
      outcome,
      question,
      models,
      loadEarlier: async () => (conversationId ? loadEarlier(supabase, chatId, answerId) : []),
      search,
      reserve: (neurons) => reserveNeurons(supabase, answerId, neurons),
      save: (result) => saveAnswer(supabase, answerId, result),
      showDetails: true,
      startedAt,
    });
  } catch (error) {
    if (error instanceof AccessDeniedError) return refusal(error.message, 403);
    console.error("[chat]", error);
    return refusal("Something went wrong on our side. Please try again.", 500);
  }
}
