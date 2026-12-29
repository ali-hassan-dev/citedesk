import { DefaultChatTransport } from "ai";
import { type ChatMessage, type Source, type SourceText, askAgainText, textOf } from "@/lib/chat/messages";
import type { WidgetSession } from "./session";
import { type StoredChat, newSecret } from "./storage";

// The chat window's line to our server. It holds the pass, which is renewed
// when it runs out, and the id and secret of this visitor's chat.

type Options = {
  session: Pick<WidgetSession, "pass">;
  stored: Pick<StoredChat, "conversationId" | "secret" | "opened">;
  /** Asks the shop's page for a new pass. */
  renewPass: () => Promise<string>;
  /** No more questions today, and why. */
  onClosed: (why: string) => void;
};

export type History = { messages: ChatMessage[]; writing: boolean };

export class Connection {
  private pass: string;
  private chat: Pick<StoredChat, "conversationId" | "secret" | "opened">;
  readonly transport: DefaultChatTransport<ChatMessage>;

  constructor(private readonly options: Options) {
    this.pass = options.session.pass;
    const { conversationId, secret, opened } = options.stored;
    this.chat = { conversationId, secret, opened };
    this.transport = new DefaultChatTransport<ChatMessage>({
      api: "/api/widget/chat",
      // Only the new question goes out. The server knows the rest.
      prepareSendMessagesRequest: ({ messages }) => {
        const newest = messages.at(-1);
        return { body: this.question(newest ? textOf(newest) : "") };
      },
      fetch: (input, init) => this.ask(String(input), String(init?.body), init?.signal ?? null),
    });
  }

  /** What the tab has to remember for the next page. */
  toStore(): Pick<StoredChat, "conversationId" | "secret" | "opened"> {
    return this.chat;
  }

  started(conversationId: string): void {
    this.chat = { ...this.chat, conversationId };
  }

  /** Remembers a saved answer that was opened before the chat began, so our server knows what "it" refers to. */
  openedStarter(position: number): void {
    if (!this.chat.conversationId) this.chat = { ...this.chat, opened: [...this.chat.opened, position] };
  }

  /** The whole chat from our server. Null when there is none yet. */
  async history(): Promise<History | null> {
    const chat = this.ownChat();
    if (!chat) return null;
    const response = await this.call("/api/widget/history", JSON.stringify(chat));
    if (!response.ok) throw new RefusedError(await response.text());
    return (await response.json()) as History;
  }

  readonly loadSource = async ({ sectionId }: Source): Promise<SourceText> => {
    try {
      const response = await this.call("/api/widget/source", JSON.stringify({ chat: this.ownChat(), sectionId }));
      if (!response.ok) return { status: "error", message: await response.text() };
      const text = (await response.json()) as { status: "found"; content: string } | { status: "gone" };
      return text.status === "found" ? { ...text, url: null } : text;
    } catch {
      return { status: "error", message: "The source could not be loaded. Please try again." };
    }
  };

  private ownChat() {
    const { conversationId, secret } = this.chat;
    return conversationId ? { conversationId, secret } : null;
  }

  private question(question: string) {
    const { conversationId, secret, opened } = this.chat;
    return { conversationId, secret, starters: conversationId ? [] : opened, question };
  }

  private async ask(path: string, body: string, signal: AbortSignal | null): Promise<Response> {
    const response = await this.call(path, body, signal);
    if (response.ok) return response;
    const text = await response.text();
    // Deleted on our side after 30 days. The next question starts a new chat.
    if (response.status === 404) this.chat = { conversationId: null, secret: newSecret(), opened: [] };
    const again = response.headers.get("retry-after");
    if (!again) throw new RefusedError(text);
    this.options.onClosed(`${text} ${askAgainText(new Date(again))}`);
    throw new ClosedError();
  }

  /** Sends the pass and never a cookie. A pass that ran out is renewed once. */
  private async call(path: string, body: string, signal: AbortSignal | null = null): Promise<Response> {
    const send = () =>
      fetch(path, {
        method: "POST",
        headers: { authorization: `Bearer ${this.pass}`, "content-type": "application/json" },
        body,
        credentials: "omit",
        signal,
      });
    const response = await send();
    if (response.status !== 401) return response;
    try {
      this.pass = await this.options.renewPass();
    } catch (error) {
      throw new RefusedError(error instanceof Error ? error.message : "The chat could not reconnect. Please try again.");
    }
    return send();
  }
}

/** Our server said no, with a reason for the visitor. Any other error means that the connection broke. */
export class RefusedError extends Error {}

/** Nothing to show next to the question: onClosed already said why. */
export class ClosedError extends RefusedError {}
