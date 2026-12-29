import "server-only";
import { z } from "zod";
import type { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/database.types";
import { type ChatMessage, REFUSAL_TEXT, type Outcome, type Source } from "./messages";
import { CHAT_MODELS } from "./models";
import type { EarlierMessage } from "./prompt";
import type { RefusalReason } from "./reader";

// Reads chats from the database. Every query runs as the signed-in person,
// so RLS leaves only their own chats.

type Supabase = Awaited<ReturnType<typeof createClient>>;
type MessageRow = Tables<"messages">;
/** What the page shows. The rest is only there for the person testing the bot, never for visitors. */
type ShownRow = Pick<MessageRow, "id" | "role" | "content" | "status" | "reason" | "searched_for"> & {
  sources: unknown;
} & Partial<Pick<MessageRow, "model" | "neurons" | "first_word_ms" | "total_ms" | "best_similarity">>;

/** Three questions and their answers. Enough to know what "it" refers to. */
const EARLIER_MESSAGES = 6;
const RECENT_CHATS = 20;

const sourcesSchema = z.array(
  z.object({
    number: z.number(),
    sectionId: z.number(),
    documentId: z.string(),
    documentName: z.string(),
    heading: z.string(),
    pageStart: z.number().nullable(),
    pageEnd: z.number().nullable(),
  }),
);

export type ChatSummary = { id: string; firstQuestion: string; lastMessageAt: string };

export async function listChats(supabase: Supabase, workspaceId: string): Promise<ChatSummary[]> {
  const { data, error } = await supabase
    .from("conversations")
    .select("id, last_message_at, messages(content)")
    .eq("workspace_id", workspaceId)
    .eq("messages.role", "user")
    .order("last_message_at", { ascending: false })
    .order("position", { referencedTable: "messages", ascending: true })
    .limit(RECENT_CHATS)
    .limit(1, { referencedTable: "messages" });
  if (error) throw error;
  return data.map((row) => ({
    id: row.id,
    firstQuestion: row.messages[0]?.content ?? "Empty chat",
    lastMessageAt: row.last_message_at,
  }));
}

/** A whole chat, ready for the page. Null when it doesn't exist or isn't theirs. */
export async function loadChat(supabase: Supabase, workspaceId: string, chatId: string): Promise<ChatMessage[] | null> {
  const { data, error } = await supabase
    .from("messages")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("conversation_id", chatId)
    .order("position", { ascending: true });
  if (error) throw error;
  return data.length > 0 ? data.map(toChatMessage) : null;
}

/** The messages before the question that was just saved, oldest first. */
export async function loadEarlier(supabase: Supabase, chatId: string, answerId: string): Promise<EarlierMessage[]> {
  const { data, error } = await supabase
    .from("messages")
    .select("id, role, content, reason")
    .eq("conversation_id", chatId)
    .order("position", { ascending: false })
    // The newest two are the new question and its empty answer.
    .limit(EARLIER_MESSAGES + 2);
  if (error) throw error;
  const newest = data.findIndex((row) => row.id === answerId);
  return data
    .slice(newest + 2)
    .slice(0, EARLIER_MESSAGES)
    .reverse()
    .map((row) => ({
      role: row.role === "user" ? "user" : "assistant",
      content: row.content || REFUSAL_TEXT[(row.reason as RefusalReason | null) ?? "model_error"],
    }));
}

export function readSources(value: unknown): Source[] {
  const parsed = sourcesSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

export function toChatMessage(row: ShownRow): ChatMessage {
  if (row.role === "user") return { id: row.id, role: "user", parts: [{ type: "text", text: row.content }] };

  const parts: ChatMessage["parts"] = [];
  if (row.searched_for) parts.push({ type: "data-searchedFor", data: { text: row.searched_for } });
  const sources = readSources(row.sources);
  if (sources.length > 0) parts.push({ type: "data-sources", data: { sources } });
  if (row.content) parts.push({ type: "text", text: row.content, state: "done" });
  if (row.status && row.status !== "pending") {
    parts.push({
      type: "data-outcome",
      data: {
        status: row.status as Outcome["status"],
        reason: row.reason as RefusalReason | null,
        ...(row.model !== undefined && {
          details: {
            model: modelLabel(row.model),
            neurons: row.neurons ?? null,
            firstWordMs: row.first_word_ms ?? null,
            totalMs: row.total_ms ?? null,
            bestSimilarity: row.best_similarity ?? null,
          },
        }),
      },
    });
  }
  return { id: row.id, role: "assistant", parts };
}

export function modelLabel(id: string | null): string | null {
  return CHAT_MODELS.find((model) => model.id === id)?.label ?? id;
}
