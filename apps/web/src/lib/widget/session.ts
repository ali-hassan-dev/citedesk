import type { Source } from "@/lib/chat/messages";

// What goes between the shop's page (public/widget.js), the chat window
// (/widget) and our server. Safe in browser components.

export type Starter = {
  position: number;
  question: string;
  /** The saved answer. Null until somebody asked the question once. */
  answer: string | null;
  sources: Source[];
};

/** What a shop's page gets when somebody opens the chat. */
export type WidgetSession = {
  key: string;
  pass: string;
  name: string;
  greeting: string;
  color: string;
  starters: Starter[];
  /** When today's share is used up: the moment it starts again. */
  closedUntil: string | null;
};

/** From the shop's page to the chat window. */
export type ToChat =
  | { type: "citedesk:session"; session: WidgetSession }
  | { type: "citedesk:failed"; message: string }
  /** The chat was opened with a click, so the cursor may go to the text field. */
  | { type: "citedesk:focus" };

/** From the chat window to the shop's page. */
export type ToShop = { type: "citedesk:ready" } | { type: "citedesk:close" } | { type: "citedesk:renew" };

/** The start of the next day in UTC, when Cloudflare's free allowance and all our daily counts start again. */
export function nextDay(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}
