"use client";

import { useChat } from "@ai-sdk/react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Answer } from "@/components/chat/answer";
import { type ChatMessage, REFUSAL_TEXT, type Step, askAgainText, stepText, textOf } from "@/lib/chat/messages";
import { MAX_QUESTION_CHARACTERS } from "@/lib/validation";
import { readableOn } from "@/lib/widget/color";
import { ClosedError, Connection, RefusedError } from "@/lib/widget/connection";
import { type Starter, type WidgetSession, nextDay } from "@/lib/widget/session";
import { type StoredChat, newSecret, readChat, saveChat } from "@/lib/widget/storage";
import type { RenewPass } from "./widget-window";

const USED_UP = "The assistant has answered all it can for today.";
const NOT_RECEIVED = "Your last question didn't reach us. Please ask it again.";
/** While our server is still writing an answer that we lost sight of. */
const LOOK_AGAIN_MS = 1500;
const LOOK_FOR_MS = 100_000;

type Props = {
  session: WidgetSession;
  renewPass: RenewPass;
  /** Goes up each time somebody opens the chat with a click. */
  opened: number;
  onClose: () => void;
};

export function WidgetChat({ session, renewPass, opened, onClose }: Props) {
  // What this tab knows from the last page, or a new chat.
  const [stored] = useState<StoredChat>(
    () => readChat(session.key) ?? { conversationId: null, secret: newSecret(), messages: [], opened: [], waiting: false },
  );
  /** Why no more questions can be asked today. */
  const [closed, setClosed] = useState(() =>
    session.closedUntil ? `${USED_UP} ${askAgainText(new Date(session.closedUntil))}` : null,
  );
  const [connection] = useState(() => new Connection({ session, stored, renewPass, onClosed: setClosed }));
  const [shownStarters, setShownStarters] = useState<number[]>(stored.opened);
  const [question, setQuestion] = useState("");
  const [step, setStep] = useState<Step | null>(null);
  // The last page was left while an answer was being written.
  const [catchingUp, setCatchingUp] = useState(stored.waiting && stored.conversationId !== null);
  const [problem, setProblem] = useState(
    stored.waiting && stored.conversationId === null ? NOT_RECEIVED : null,
  );
  const lastQuestion = useRef(textOf(stored.messages.findLast((message) => message.role === "user") ?? NO_MESSAGE));

  // The connection broke before the end of the answer. Safari also says so
  // when somebody clicks a link in the shop. Our server finishes the answer
  // anyway, so we fetch it, here or on the next page.
  const fetchLostAnswer = () => {
    if (connection.toStore().conversationId) setCatchingUp(true);
    else setProblem(NOT_RECEIVED);
  };

  const { messages, setMessages, sendMessage, status } = useChat<ChatMessage>({
    messages: stored.messages,
    transport: connection.transport,
    onData: (part) => {
      if (part.type === "data-step") setStep(part.data);
      if (part.type === "data-conversation") connection.started(part.data.id);
      if (part.type === "data-outcome" && part.data.reason === "budget") {
        setClosed(`${USED_UP} ${askAgainText(new Date(nextDay()))}`);
      }
    },
    onError: (error) => {
      if (!(error instanceof RefusedError)) fetchLostAnswer();
      else if (!(error instanceof ClosedError)) setProblem(error.message);
    },
    onFinish: ({ message, isError }) => {
      setStep(null);
      if (!isError && !message.parts.some((part) => part.type === "data-outcome")) fetchLostAnswer();
    },
  });
  const busy = status === "submitted" || status === "streaming" || catchingUp;

  // Keep the tab's copy up to date, also in the middle of an answer: somebody
  // may click a link in the shop at any moment.
  useEffect(() => {
    saveChat(session.key, { ...connection.toStore(), messages, waiting: busy });
  }, [session.key, connection, messages, busy]);

  useEffect(() => {
    if (!catchingUp) return;
    const giveUpAt = Date.now() + LOOK_FOR_MS;
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const look = async () => {
      try {
        const history = await connection.history();
        if (!current) return;
        if (history?.writing && Date.now() < giveUpAt) {
          timer = setTimeout(look, LOOK_AGAIN_MS);
          return;
        }
        if (history) {
          setMessages(history.messages);
          const received = history.messages.findLast((message) => message.role === "user");
          if (!received || textOf(received) !== lastQuestion.current) setProblem(NOT_RECEIVED);
        }
      } catch (error) {
        if (!current) return;
        if (!(error instanceof RefusedError) && Date.now() < giveUpAt) {
          // Still no connection, for example a phone in a tunnel.
          timer = setTimeout(look, LOOK_AGAIN_MS);
          return;
        }
        setProblem(error instanceof RefusedError ? error.message : "The chat could not be reached. Please try again.");
      }
      if (current) setCatchingUp(false);
    };
    void look();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [catchingUp, connection, setMessages]);

  // Keep the newest message in view, also while an answer is growing.
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (messages.length > 0) end.current?.scrollIntoView({ block: "nearest" });
  }, [messages, closed, problem]);

  // Opened with a click: the cursor goes to the text field. On a phone that
  // would push the keyboard over the starter questions, so there the chat
  // itself gets the focus, which is enough for a screen reader.
  const field = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (opened === 0) return;
    const target = field.current?.disabled || matchMedia("(pointer: coarse)").matches ? log.current : field.current;
    const giveUpAt = performance.now() + 1000;
    let next = 0;
    const takeFocus = () => {
      target?.focus();
      // On a first visit, Safari can refuse the focus for a moment. Keep
      // trying, unless something else has it by now.
      if (document.activeElement === document.body && performance.now() < giveUpAt) next = requestAnimationFrame(takeFocus);
    };
    takeFocus();
    return () => cancelAnimationFrame(next);
  }, [opened]);

  function ask(text: string) {
    setProblem(null);
    setStep(null);
    lastQuestion.current = text;
    void sendMessage({ text });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy || closed) return;
    setQuestion("");
    ask(text);
  }

  function openStarter(starter: Starter) {
    setShownStarters((shown) => [...shown, starter.position]);
    log.current?.focus();
    if (starter.answer === null) return ask(starter.question);
    connection.openedStarter(starter.position);
    setProblem(null);
    setMessages((current) => [...current, ...starterMessages(starter)]);
  }

  // The saved answers also work when today's share is used up.
  const asked = messages.some((message) => message.role === "user" && !message.id.startsWith(STARTER_ID));
  const starters =
    busy || (asked && !closed)
      ? []
      : session.starters.filter((starter) => !shownStarters.includes(starter.position) && (starter.answer !== null || !closed));
  const accent = { backgroundColor: session.color, color: readableOn(session.color) };

  return (
    <main className="flex h-dvh flex-col bg-white text-zinc-900">
      <header className="flex items-center justify-between gap-3 px-4 py-3" style={accent}>
        <div className="min-w-0">
          <h1 className="truncate font-semibold">{session.name}</h1>
          <p className="text-xs">AI assistant</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the chat"
          className="grid size-9 shrink-0 place-items-center rounded-md text-2xl leading-none focus-visible:outline-2 focus-visible:outline-current"
        >
          ×
        </button>
      </header>

      <div
        ref={log}
        tabIndex={-1}
        role="log"
        aria-label={`Chat with ${session.name}`}
        aria-live="polite"
        className="flex-1 space-y-4 overflow-y-auto p-4 focus:outline-none"
        data-testid="chat-messages"
      >
        <p className="w-fit max-w-[85%] rounded-lg bg-zinc-100 px-3 py-2 text-sm">{session.greeting}</p>
        {messages.map((message) =>
          message.role === "user" ? (
            <p
              key={message.id}
              data-testid="question"
              className="ml-auto w-fit max-w-[85%] rounded-lg px-3 py-2 text-sm break-words whitespace-pre-wrap"
              style={accent}
            >
              {textOf(message)}
            </p>
          ) : (
            <Answer
              key={message.id}
              message={message}
              loadSource={connection.loadSource}
              animate={!message.id.startsWith(STARTER_ID) && !stored.messages.some(({ id }) => id === message.id)}
              refusalText={VISITOR_REFUSALS}
            />
          ),
        )}
        {busy && !hasContent(messages.at(-1)) ? (
          <p className="text-sm text-zinc-500" role="status" data-testid="step">
            {stepText(step)}...
          </p>
        ) : null}
        {problem ? (
          <p role="alert" data-testid="problem" className="text-sm text-red-700">
            {problem}
          </p>
        ) : null}
        {closed ? (
          <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm" data-testid="closed">
            {closed}
            {starters.length > 0 ? " These questions still work:" : null}
          </p>
        ) : null}
        {starters.length > 0 ? (
          <ul className="flex flex-col items-start gap-2" aria-label="Suggested questions">
            {starters.map((starter) => (
              <li key={starter.position}>
                <button
                  type="button"
                  onClick={() => openStarter(starter)}
                  data-testid="starter"
                  className="rounded-lg border border-zinc-300 px-3 py-2 text-left text-sm hover:bg-zinc-50"
                >
                  {starter.question}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div ref={end} />
      </div>

      <form onSubmit={submit} className="space-y-2 border-t border-zinc-200 p-3">
        <div className="flex gap-2">
          <label htmlFor="question" className="sr-only">
            Your question
          </label>
          {/* 16px: iPhones zoom the page into smaller text fields. */}
          <input
            ref={field}
            id="question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={MAX_QUESTION_CHARACTERS}
            disabled={closed !== null}
            autoComplete="off"
            enterKeyHint="send"
            placeholder="Type your question"
            className="min-w-0 flex-1 rounded-md border border-zinc-300 px-3 py-2 text-base placeholder:text-zinc-500 focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900 focus:outline-none disabled:bg-zinc-100"
          />
          <button
            type="submit"
            disabled={busy || closed !== null || !question.trim()}
            className="rounded-md px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900 disabled:opacity-60"
            style={accent}
          >
            Send
          </button>
        </div>
        <p className="text-center text-xs text-zinc-500">
          Please don&apos;t share personal details. Chats are kept for 30 days.
        </p>
      </form>
    </main>
  );
}

const STARTER_ID = "starter-";
const NO_MESSAGE: ChatMessage = { id: "", role: "user", parts: [] };

const VISITOR_REFUSALS = { ...REFUSAL_TEXT, budget: USED_UP };

/** A saved answer, in the shape of an answer that was just written. */
function starterMessages(starter: Starter): ChatMessage[] {
  const id = `${STARTER_ID}${starter.position}`;
  return [
    { id: `${id}-question`, role: "user", parts: [{ type: "text", text: starter.question }] },
    {
      id: `${id}-answer`,
      role: "assistant",
      parts: [
        { type: "data-sources", data: { sources: starter.sources } },
        { type: "text", text: starter.answer ?? "", state: "done" },
        { type: "data-outcome", data: { status: "answered", reason: null } },
      ],
    },
  ];
}

/** True once the answer shows something: a sentence, or that there is none. */
function hasContent(message: ChatMessage | undefined): boolean {
  return message?.role === "assistant" && message.parts.some((part) => part.type === "text" || part.type === "data-outcome");
}
