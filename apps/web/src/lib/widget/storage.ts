import type { ChatMessage } from "@/lib/chat/messages";

// The visitor's chat in their own browser, so it follows them from page to
// page. sessionStorage belongs to one tab and is gone when the tab closes.
//
// Browsers can block storage inside a frame. Then reading finds nothing and
// saving does nothing: the chat works, but starts again on the next page.

export type StoredChat = {
  /** Null until the first question is asked. */
  conversationId: string | null;
  /** Proves to our server that the chat is this visitor's. */
  secret: string;
  messages: ChatMessage[];
  /** Positions of the starter questions opened before the chat began, in that order. */
  opened: number[];
  /** An answer was still being written when this was saved. */
  waiting: boolean;
};

const nameOf = (key: string) => `citedesk-chat-${key}`;

export function readChat(key: string): StoredChat | null {
  try {
    const text = sessionStorage.getItem(nameOf(key));
    const chat = text ? (JSON.parse(text) as Partial<StoredChat>) : null;
    // Saved by an older version of this page: start again.
    if (typeof chat?.secret !== "string" || !Array.isArray(chat.messages) || !Array.isArray(chat.opened)) return null;
    return { conversationId: null, waiting: false, ...chat } as StoredChat;
  } catch {
    return null;
  }
}

export function saveChat(key: string, chat: StoredChat): void {
  try {
    sessionStorage.setItem(nameOf(key), JSON.stringify(chat));
  } catch {
    // Blocked or full. The chat stays in memory.
  }
}

/** 32 random bytes, as 43 letters and digits. */
export function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
