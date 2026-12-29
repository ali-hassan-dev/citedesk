"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Answer } from "@/components/chat/answer";
import type { LoadSource } from "@/components/chat/source-panel";
import { buttonClass, cardClass, inputClass } from "@/components/ui";
import { type ChatMessage, type Step, askAgainText, stepText, textOf } from "@/lib/chat/messages";
import { MAX_QUESTION_CHARACTERS } from "@/lib/validation";
import { readSource } from "./actions";

type ChatProps = {
  workspaceId: string;
  slug: string;
  /** Null for a new chat. */
  chatId: string | null;
  initialMessages: ChatMessage[];
};

/**
 * Next.js hides a page you leave instead of closing it, so an unfinished new
 * chat would still be there when you come back. Start a fresh one on the way
 * out. The old one is saved and in the list.
 */
export function Chat(props: ChatProps) {
  const [round, setRound] = useState(0);
  useLayoutEffect(() => () => setRound((current) => current + 1), []);
  return <ChatWindow key={round} {...props} onNewChat={() => setRound((current) => current + 1)} />;
}

function ChatWindow({ workspaceId, slug, chatId, initialMessages, onNewChat }: ChatProps & { onNewChat: () => void }) {
  const router = useRouter();
  const [question, setQuestion] = useState("");
  // On a slow connection, somebody can type before React takes the field over.
  const keepTyped = useCallback((field: HTMLInputElement | null) => {
    if (field?.value) setQuestion(field.value);
  }, []);
  const [step, setStep] = useState<Step | null>(null);
  // The chat's id in the database. A new chat gets it with its first answer.
  const [conversationId, setConversationId] = useState(chatId);

  const [transport] = useState(
    () =>
      new DefaultChatTransport<ChatMessage>({
        api: "/api/chat",
        // Only the new message goes out. The server loads the rest itself.
        prepareSendMessagesRequest: ({ messages, body }) => {
          const newest = messages.at(-1);
          return { body: { ...body, question: newest ? textOf(newest) : "" } };
        },
        fetch: fetchAnswer,
      }),
  );
  const { messages, sendMessage, status, error, clearError } = useChat<ChatMessage>({
    messages: initialMessages,
    transport,
    onData: (part) => {
      if (part.type === "data-step") setStep(part.data);
      if (part.type === "data-conversation") setConversationId(part.data.id);
    },
    onFinish: () => {
      setStep(null);
      // Puts the chat in the list, or moves it to the top.
      router.refresh();
    },
  });
  const busy = status === "submitted" || status === "streaming";
  const loadSource = useCallback<LoadSource>(
    ({ documentId, sectionId }) => readSource({ workspaceId, documentId, sectionId }),
    [workspaceId],
  );

  // Keep the newest message in view, also while an answer is growing.
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (messages.length > 0) end.current?.scrollIntoView({ block: "nearest" });
  }, [messages]);

  function ask(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    clearError();
    setStep(null);
    setQuestion("");
    void sendMessage({ text }, { body: { workspaceId, conversationId } });
  }

  return (
    <section aria-labelledby="playground-heading" className={`${cardClass} flex min-h-[32rem] flex-col gap-4`}>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 id="playground-heading" className="text-lg font-semibold">
            Try your bot
          </h2>
          <p className="text-sm text-zinc-600">
            Ask what a customer would ask. The bot answers only from your documents, and says so when it isn&apos;t sure.
          </p>
        </div>
        {chatId ? (
          <Link href={`/app/${slug}/playground`} className={buttonClass("secondary", "shrink-0")}>
            New chat
          </Link>
        ) : (
          <button type="button" onClick={onNewChat} disabled={messages.length === 0} className={buttonClass("secondary", "shrink-0")}>
            New chat
          </button>
        )}
      </div>

      <div className="max-h-[36rem] flex-1 space-y-5 overflow-y-auto" aria-live="polite" data-testid="chat-messages">
        {messages.map((message, index) =>
          message.role === "user" ? (
            <p
              key={message.id}
              data-testid="question"
              className="ml-auto w-fit max-w-[85%] rounded-lg bg-zinc-900 px-3 py-2 text-sm whitespace-pre-wrap text-white"
            >
              {textOf(message)}
            </p>
          ) : (
            <Answer
              key={message.id}
              message={message}
              loadSource={loadSource}
              animate={index >= initialMessages.length}
            />
          ),
        )}
        {busy && !hasContent(messages.at(-1)) ? (
          <p className="text-sm text-zinc-500" role="status" data-testid="step">
            {stepText(step)}...
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-red-700">
            {error.message || "Something went wrong. Please try again."}
          </p>
        ) : null}
        <div ref={end} />
      </div>

      <form onSubmit={ask} className="flex gap-2">
        <label htmlFor="question" className="sr-only">
          Question
        </label>
        <input
          id="question"
          ref={keepTyped}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={MAX_QUESTION_CHARACTERS}
          autoComplete="off"
          placeholder="Can I return something I already used?"
          className={`${inputClass} min-w-0 flex-1`}
        />
        <button type="submit" disabled={busy || !question.trim()} className={buttonClass()}>
          Ask
        </button>
      </form>
    </section>
  );
}

/** A refusal because of a daily limit says when that limit ends. Add it in the person's own time. */
const fetchAnswer: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  const again = response.ok ? null : response.headers.get("retry-after");
  if (!again) return response;
  throw new Error(`${await response.text()} ${askAgainText(new Date(again))}`);
};

/** True once the answer shows something: a sentence, or that there is none. */
function hasContent(message: ChatMessage | undefined): boolean {
  return message?.role === "assistant" && message.parts.some((part) => part.type === "text" || part.type === "data-outcome");
}
