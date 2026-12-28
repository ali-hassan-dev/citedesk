import { consumeStream, createUIMessageStream, createUIMessageStreamResponse, type UIMessageStreamWriter } from "ai";
import { after } from "next/server";
import { AccessDeniedError, requireMembership } from "@/lib/auth/require-membership";
import { type AnswerResult, type SearchOutcome, answerQuestion } from "@/lib/chat/answer";
import { loadEarlier, modelLabel } from "@/lib/chat/conversations";
import type { ChatMessage } from "@/lib/chat/messages";
import { neuronsToReserve } from "@/lib/chat/models";
import { readyModels } from "@/lib/chat/provider";
import { beginQuestion, chatIsSetUp, reserveNeurons, saveAnswer } from "@/lib/chat/signed";
import { serverEnv } from "@/lib/env.server";
import { embedQuestion, toVectorText } from "@/lib/ingest/embed";
import { SECTIONS_READ } from "@/lib/search/results";
import { isFriendlyDatabaseError } from "@/lib/server-actions";
import { chatRequestSchema, firstError } from "@/lib/validation";

// One question in the Playground. The browser sends the chat's id and the new
// message, nothing else: earlier messages come from the database, where
// nobody can edit them.

/** Seconds. The slowest path (two rewrites, two silent models) stays under it. */
export const maxDuration = 90;

const refusal = (message: string, status: number, headers: Record<string, string> = {}) =>
  new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });

export async function POST(request: Request): Promise<Response> {
  const startedAt = performance.now();
  const parsed = chatRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refusal(firstError(parsed.error), 400);
  const { workspaceId, conversationId, question } = parsed.data;

  try {
    const { supabase, user } = await requireMembership(workspaceId);

    const settings = serverEnv();
    const models = readyModels({
      chosenModel: settings.CHAT_MODEL,
      cloudflareAccountId: settings.CLOUDFLARE_ACCOUNT_ID,
      cloudflareToken: settings.CLOUDFLARE_API_TOKEN,
      anthropicKey: settings.ANTHROPIC_API_KEY,
      baseUrl: settings.CHAT_API_BASE_URL,
    });
    if (!chatIsSetUp() || !models[0]) {
      console.error("[chat] CHAT_SIGNING_SECRET or the model's key is not set. See docs/setup.md.");
      return refusal("The chat isn't set up yet.", 503);
    }

    // Checks every limit, reserves part of today's budget, saves the question.
    const reserve = neuronsToReserve(models[0].info);
    const { data, error } = await beginQuestion(supabase, { userId: user.id, workspaceId, conversationId, question, reserve });
    if (isFriendlyDatabaseError(error)) {
      // A daily limit comes with the time it starts again. The page shows
      // that in the person's own time zone, which the server doesn't know.
      const again: Record<string, string> = error.details ? { "retry-after": new Date(error.details).toUTCString() } : {};
      return refusal(error.message, 429, again);
    }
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
      return {
        searchedByMeaning: embedded !== null,
        sections: found.data.map((row) => ({
          id: row.chunk_id,
          documentId: row.document_id,
          documentName: row.document_name,
          heading: row.heading,
          content: row.content,
          pageStart: row.page_start as number | null,
          pageEnd: row.page_end as number | null,
          similarity: row.similarity as number | null,
          // Next to a meaning search, only codes and numbers are matched as words.
          exactMatch: embedded !== null && (row.keyword_rank as number | null) !== null,
        })),
      };
    };

    const run = async (writer: UIMessageStreamWriter<ChatMessage>) => {
      writer.write({ type: "start", messageId: answerId });
      writer.write({ type: "data-conversation", data: { id: chatId }, transient: true });
      if (outcome === "budget") {
        // Already saved as refused by chat_begin.
        writer.write({ type: "data-outcome", id: "outcome", data: { status: "refused", reason: "budget" } });
        writer.write({ type: "finish" });
        return;
      }

      const earlier = conversationId ? await loadEarlier(supabase, chatId, answerId) : [];
      const answer = answerQuestion({
        question,
        earlier,
        search,
        models,
        reserve: (neurons) => reserveNeurons(supabase, answerId, neurons),
        startedAt,
      });
      const result = await sendAnswer(answer, writer);
      const saved = await saveAnswer(supabase, answerId, result);
      writer.write({
        type: "data-outcome",
        id: "outcome",
        data: {
          status: result.status,
          reason: result.reason,
          ...(saved && {
            details: {
              model: modelLabel(result.model),
              neurons: result.neurons,
              firstWordMs: result.firstWordMs,
              totalMs: result.totalMs,
              bestSimilarity: result.bestSimilarity,
            },
          }),
        },
      });
      writer.write({ type: "finish" });
    };

    // The answer is written, saved and counted even when the tab is closed:
    // after() keeps the server running until it is done, and consumeStream
    // keeps reading when the browser no longer does.
    const done = Promise.withResolvers<void>();
    after(() => done.promise);
    return createUIMessageStreamResponse({
      stream: createUIMessageStream<ChatMessage>({
        execute: ({ writer }) => run(writer).finally(() => done.resolve()),
        onError: (failure) => {
          console.error("[chat]", failure);
          return "Something went wrong on our side. Please try again.";
        },
      }),
      consumeSseStream: consumeStream,
    });
  } catch (error) {
    if (error instanceof AccessDeniedError) return refusal(error.message, 403);
    console.error("[chat]", error);
    return refusal("Something went wrong on our side. Please try again.", 500);
  }
}

/** Passes each event on to the browser and returns the result, which is only for the server. */
async function sendAnswer(
  answer: ReturnType<typeof answerQuestion>,
  writer: UIMessageStreamWriter<ChatMessage>,
): Promise<AnswerResult> {
  for (let sentence = 1; ; ) {
    const { value, done } = await answer.next();
    if (done) return value;
    if (value.type === "step") {
      const data = value.step === "reading" ? { step: value.step, sections: value.sections } : { step: value.step };
      writer.write({ type: "data-step", data, transient: true });
    } else if (value.type === "searched_for") {
      writer.write({ type: "data-searchedFor", data: { text: value.text } });
    } else if (value.type === "sources") {
      writer.write({ type: "data-sources", data: { sources: value.sources } });
    } else if (value.type === "text") {
      // One part per sentence, so the page can animate each as it arrives.
      const id = String(sentence++);
      writer.write({ type: "text-start", id });
      writer.write({ type: "text-delta", id, delta: value.text });
      writer.write({ type: "text-end", id });
    } else {
      writer.write({ type: "data-outcome", id: "outcome", data: { status: value.status, reason: value.reason } });
    }
  }
}
