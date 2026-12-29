import { z } from "zod";
import { MAX_QUESTION_CHARACTERS } from "@/lib/validation";

// What the widget may send us. Everything is checked here first; the
// database checks again.

export const KEY_PATTERN = /^wk_[0-9a-f]{32}$/;

const conversationId = z.uuid({ error: "Unknown chat." });
/** 32 random bytes from the visitor's browser. */
const secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/, { error: "Unknown chat." });
const ownChat = z.object({ conversationId, secret });

export const passRequestSchema = z.object({ key: z.string().regex(KEY_PATTERN) });

export const visitorQuestionSchema = z.object({
  conversationId: conversationId.nullable(),
  secret,
  starters: z.array(z.number().int().min(1).max(3)).max(3),
  question: z
    .string({ error: "Type a question." })
    .trim()
    .min(1, { error: "Type a question." })
    .max(MAX_QUESTION_CHARACTERS, { error: `A question can be at most ${MAX_QUESTION_CHARACTERS} characters.` }),
});

export const visitorChatSchema = ownChat;

export const visitorSourceSchema = z.object({
  /** Null when only starter questions were opened so far. */
  chat: ownChat.nullable(),
  sectionId: z.number().int().positive(),
});
