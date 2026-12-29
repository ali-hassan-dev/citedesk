import type { SearchOutcome } from "@/lib/chat/answer";
import { neuronsToReserve } from "@/lib/chat/models";
import { chatModels, limitReply, refusal, sendAnswer, toFoundSection } from "@/lib/chat/respond";
import { embedQuestion } from "@/lib/ingest/embed";
import { isFriendlyDatabaseError } from "@/lib/server-actions";
import { firstError } from "@/lib/validation";
import { beginVisitorQuestion, reserveForVisitor, saveVisitorAnswer, searchForVisitor } from "@/lib/widget/database";
import { passOf } from "@/lib/widget/pass";
import { visitorQuestionSchema } from "@/lib/widget/requests";
import { visitorOf } from "@/lib/widget/visitor";

// One question from a visitor. The answer comes from the same code as in the
// Playground (lib/chat/respond.ts). Only the way in is different: a pass
// instead of a login, and seven signed database functions instead of a
// person's own rights.

/** Seconds, as in the Playground's route. */
export const maxDuration = 90;

export async function POST(request: Request): Promise<Response> {
  const startedAt = performance.now();
  const pass = passOf(request);
  if (!pass) return refusal("Your chat has to reconnect. Please try again.", 401);
  const parsed = visitorQuestionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refusal(firstError(parsed.error), 400);
  const { conversationId, secret, starters, question } = parsed.data;

  try {
    const models = chatModels();
    if (!models) return refusal("The chat isn't set up yet.", 503);

    // Checks the widget, the website and every limit, reserves part of
    // today's share and saves the question.
    const { data, error } = await beginVisitorQuestion({
      pass,
      visitor: visitorOf(request),
      conversationId,
      secret,
      starters,
      question,
      reserve: neuronsToReserve(models[0].info),
    });
    // The chat was deleted, after 30 days. The chat window then starts a new one.
    if (error?.hint === "chat_not_found") return refusal(error.message, 404);
    if (isFriendlyDatabaseError(error)) return limitReply(error);
    if (error) throw error;
    const { answerId, chatId, workspaceId, outcome, earlier } = data;

    const search = async (text: string): Promise<SearchOutcome> => {
      const embedded = await embedQuestion(text);
      const found = await searchForVisitor(answerId, workspaceId, text, embedded?.embedding ?? null);
      const searchedByMeaning = embedded !== null;
      return { searchedByMeaning, sections: found.map((row) => toFoundSection(row, searchedByMeaning)) };
    };

    return sendAnswer({
      answerId,
      chatId,
      outcome,
      question,
      models,
      loadEarlier: async () => earlier,
      search,
      reserve: (neurons) => reserveForVisitor(answerId, neurons),
      save: (result) => saveVisitorAnswer(answerId, result),
      showDetails: false,
      startedAt,
    });
  } catch (error) {
    console.error("[widget]", error);
    return refusal("Something went wrong on our side. Please try again.", 500);
  }
}
