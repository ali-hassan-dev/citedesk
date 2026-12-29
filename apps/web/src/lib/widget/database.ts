import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { type PostgrestError, createClient } from "@supabase/supabase-js";
import type { AnswerResult } from "@/lib/chat/answer";
import { readSources } from "@/lib/chat/conversations";
import { REFUSAL_TEXT } from "@/lib/chat/messages";
import type { EarlierMessage } from "@/lib/chat/prompt";
import type { RefusalReason } from "@/lib/chat/reader";
import { answerPayload, saveWithRetry, signCall } from "@/lib/chat/signed";
import { publicEnv } from "@/lib/env";
import { toVectorText } from "@/lib/ingest/embed";
import { SECTIONS_READ } from "@/lib/search/results";
import type { Database } from "@/lib/supabase/database.types";
import type { Pass } from "./pass";
import type { Starter } from "./session";

// The seven database functions a visitor's request can reach. This client is
// nobody: it never looks at sign-in cookies, so the dashboard's login can't
// change what the widget does. Everything else is refused to it, and each of
// the seven only trusts text that signCall() signed.

type Functions = Database["public"]["Functions"];
type WidgetFunction = Extract<keyof Functions, `widget_${string}`>;

const visitors = () =>
  createClient<Database>(publicEnv.NEXT_PUBLIC_SUPABASE_URL, publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

type Reply<T> = { data: T; error: null } | { data: null; error: PostgrestError };

async function call<Name extends WidgetFunction>(
  name: Name,
  id: string,
  payload: string,
): Promise<Reply<Functions[Name]["Returns"]>> {
  // All seven take the same four arguments. TypeScript can't tell that from a name it doesn't know yet.
  const reply = await visitors().rpc(name as "widget_chat", { p_id: id, ...signCall(name, id, payload) });
  return reply.error ? { data: null, error: reply.error } : { data: reply.data as unknown as Functions[Name]["Returns"], error: null };
}

/** The secret that proves a chat is the visitor's own. Only its hash leaves our server. */
const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** What a visitor sends about their own chat. */
export type OwnChat = { conversationId: string; secret: string };

const ownChat = (pass: Pass, chat: OwnChat | null) => ({
  key: pass.key,
  site: pass.site,
  conversation_id: chat?.conversationId ?? null,
  secret_hash: chat && hashOf(chat.secret),
});

export type WidgetLook = {
  name: string;
  greeting: string;
  color: string;
  siteAllowed: boolean;
  hasRoom: boolean;
  starters: Starter[];
};

/** Null when there is no such widget, or it is switched off. */
export async function loadWidget(key: string, site: string | null, reserve: number): Promise<WidgetLook | null> {
  const { data, error } = await call("widget_settings", randomUUID(), JSON.stringify({ key, site, reserve }));
  if (error) throw error;
  const widget = data[0];
  if (!widget) return null;
  type SavedStarter = { position: number; question: string; answer: string | null; sources: unknown };
  return {
    name: widget.bot_name,
    greeting: widget.greeting,
    color: widget.color,
    siteAllowed: widget.site_allowed,
    hasRoom: widget.has_room,
    starters: (widget.starters as SavedStarter[]).map((starter) => ({ ...starter, sources: readSources(starter.sources) })),
  };
}

export type VisitorQuestion = {
  pass: Pass;
  visitor: string;
  /** Null starts a new chat. */
  conversationId: string | null;
  secret: string;
  /** Positions of the starter questions opened before the chat began. */
  starters: number[];
  question: string;
  reserve: number;
};

type Begun = {
  answerId: string;
  chatId: string;
  workspaceId: string;
  outcome: "go" | "budget";
  earlier: EarlierMessage[];
};

export async function beginVisitorQuestion(asked: VisitorQuestion): Promise<Reply<Begun>> {
  const answerId = randomUUID();
  const { data, error } = await call(
    "widget_begin",
    answerId,
    JSON.stringify({
      key: asked.pass.key,
      site: asked.pass.site,
      visitor: asked.visitor,
      conversation_id: asked.conversationId,
      secret_hash: hashOf(asked.secret),
      starters: asked.starters,
      question: asked.question,
      reserve: asked.reserve,
    }),
  );
  if (error) return { data: null, error };
  const begun = data[0]!;
  type Row = { role: string; content: string; reason: RefusalReason | null };
  return {
    data: {
      answerId,
      chatId: begun.conversation_id,
      workspaceId: begun.workspace_id,
      outcome: begun.outcome as Begun["outcome"],
      earlier: (begun.earlier as Row[]).map((row) => ({
        role: row.role === "user" ? "user" : "assistant",
        content: row.content || REFUSAL_TEXT[row.reason ?? "model_error"],
      })),
    },
    error: null,
  };
}

/** Searches the workspace of a question that is being answered right now. */
export async function searchForVisitor(answerId: string, workspaceId: string, text: string, embedding: number[] | null) {
  const { data, error } = await call(
    "widget_search",
    answerId,
    JSON.stringify({ workspace_id: workspaceId, embedding: embedding && toVectorText(embedding), text, k: SECTIONS_READ }),
  );
  if (error) throw error;
  return data;
}

export async function reserveForVisitor(answerId: string, neurons: number): Promise<boolean> {
  const { data, error } = await call("widget_reserve", answerId, JSON.stringify({ reserve: neurons }));
  if (error) throw error;
  return data;
}

export function saveVisitorAnswer(answerId: string, result: AnswerResult): Promise<boolean> {
  const payload = answerPayload(result);
  return saveWithRetry(() => call("widget_finish", answerId, payload));
}

/** The visitor's own chat, oldest message first. */
export function loadVisitorChat(pass: Pass, chat: OwnChat) {
  return call("widget_chat", randomUUID(), JSON.stringify(ownChat(pass, chat)));
}

/** The text of a source that an answer in the visitor's own chat, or a saved starter answer, names. */
export async function loadVisitorSource(pass: Pass, chat: OwnChat | null, sectionId: number) {
  const { data, error } = await call(
    "widget_source",
    randomUUID(),
    JSON.stringify({ ...ownChat(pass, chat), section_id: sectionId }),
  );
  return error ? { data: null, error } : { data: data[0] ?? null, error: null };
}
