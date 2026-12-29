import "server-only";
import { consumeStream, createUIMessageStream, createUIMessageStreamResponse, type UIMessageStreamWriter } from "ai";
import { after } from "next/server";
import { serverEnv } from "@/lib/env.server";
import type { Database } from "@/lib/supabase/database.types";
import { type AnswerResult, type FoundSection, type SearchOutcome, answerQuestion } from "./answer";
import { modelLabel } from "./conversations";
import type { ChatMessage } from "./messages";
import type { EarlierMessage } from "./prompt";
import { type ReadyModel, readyModels } from "./provider";
import { chatIsSetUp } from "./signed";

// What the Playground's route and the widget's route share: the models, how
// a refusal looks, and sending one answer sentence by sentence while it is
// written, saved and counted.

export const refusal = (message: string, status: number, headers: Record<string, string> = {}) =>
  new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });

/**
 * A limit from the database, as a reply. A daily limit comes with the time it
 * starts again. The page shows that in the person's own time zone, which the
 * server doesn't know.
 */
export function limitReply(error: { message: string; details?: string | null }): Response {
  return refusal(error.message, 429, error.details ? { "retry-after": new Date(error.details).toUTCString() } : {});
}

/** The models to try, best first. Null, and a line in the log, when the chat isn't set up. */
export function chatModels(): [ReadyModel, ...ReadyModel[]] | null {
  const settings = serverEnv();
  const [first, ...others] = readyModels({
    chosenModel: settings.CHAT_MODEL,
    cloudflareAccountId: settings.CLOUDFLARE_ACCOUNT_ID,
    cloudflareToken: settings.CLOUDFLARE_API_TOKEN,
    anthropicKey: settings.ANTHROPIC_API_KEY,
    baseUrl: settings.CHAT_API_BASE_URL,
  });
  if (chatIsSetUp() && first) return [first, ...others];
  console.error("[chat] CHAT_SIGNING_SECRET or the model's key is not set. See docs/setup.md.");
  return null;
}

type SearchRow = Database["public"]["Functions"]["search_chunks"]["Returns"][number];

/** A row from search_chunks or widget_search, as the answering code reads it. */
export function toFoundSection(row: SearchRow, searchedByMeaning: boolean): FoundSection {
  return {
    id: row.chunk_id,
    documentId: row.document_id,
    documentName: row.document_name,
    heading: row.heading,
    content: row.content,
    pageStart: row.page_start as number | null,
    pageEnd: row.page_end as number | null,
    similarity: row.similarity as number | null,
    // Next to a meaning search, only codes and numbers are matched as words.
    exactMatch: searchedByMeaning && (row.keyword_rank as number | null) !== null,
  };
}

export type AnswerToSend = {
  answerId: string;
  chatId: string;
  outcome: "go" | "budget";
  question: string;
  models: ReadyModel[];
  loadEarlier: () => Promise<EarlierMessage[]>;
  search: (text: string) => Promise<SearchOutcome>;
  reserve: (neurons: number) => Promise<boolean>;
  save: (result: AnswerResult) => Promise<boolean>;
  /** The model, its speed and what it used. For the person testing the bot, not for visitors. */
  showDetails: boolean;
  startedAt: number;
};

/** Streams the answer to a question that chat_begin or widget_begin let through. */
export function sendAnswer(options: AnswerToSend): Response {
  const { answerId, chatId, outcome, question, models, loadEarlier, search, reserve, save, showDetails, startedAt } = options;

  const run = async (writer: UIMessageStreamWriter<ChatMessage>) => {
    writer.write({ type: "start", messageId: answerId });
    writer.write({ type: "data-conversation", data: { id: chatId }, transient: true });
    if (outcome === "budget") {
      // Already saved as refused by the database.
      writer.write({ type: "data-outcome", id: "outcome", data: { status: "refused", reason: "budget" } });
      writer.write({ type: "finish" });
      return;
    }

    const answer = answerQuestion({ question, earlier: await loadEarlier(), search, models, reserve, startedAt });
    const result = await passOn(answer, writer);
    const saved = await save(result);
    writer.write({
      type: "data-outcome",
      id: "outcome",
      data: {
        status: result.status,
        reason: result.reason,
        ...(saved &&
          showDetails && {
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
}

/** Passes each event on to the browser and returns the result, which is only for the server. */
async function passOn(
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
