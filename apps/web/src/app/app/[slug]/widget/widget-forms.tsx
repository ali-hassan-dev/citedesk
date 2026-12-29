"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { FormMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { buttonClass, inputClass, labelClass } from "@/components/ui";
import { IDLE } from "@/lib/action-state";
import { type ChatMessage, REFUSAL_TEXT, splitCitations } from "@/lib/chat/messages";
import { colorWarning } from "@/lib/widget/color";
import type { WidgetSettings } from "@/lib/widget/dashboard";
import type { Starter } from "@/lib/widget/session";
import {
  MAX_GREETING_CHARACTERS,
  MAX_NAME_CHARACTERS,
  MAX_SITES,
  MAX_STARTERS,
  MAX_STARTER_CHARACTERS,
} from "@/lib/widget/settings";
import { createWidget, saveStarters, saveWidget } from "./actions";

const hintClass = "text-sm text-zinc-600";

export function CreateWidgetForm({ workspaceId }: { workspaceId: string }) {
  const [state, formAction] = useActionState(createWidget, IDLE);
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <SubmitButton pendingText="Setting up...">Set up the widget</SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}

export function WidgetSettingsForm({
  workspaceId,
  widget,
  documents,
}: {
  workspaceId: string;
  widget: WidgetSettings;
  /** The names of the documents visitors can read parts of. */
  documents: string[];
}) {
  const [state, formAction] = useActionState(saveWidget, IDLE);
  // React clears a form after its action. These keep what was typed, also
  // when the server refused it.
  const [form, setForm] = useState({
    enabled: widget.enabled,
    name: widget.name,
    greeting: widget.greeting,
    color: widget.color,
    sites: widget.sites.join("\n"),
  });
  const set = (change: Partial<typeof form>) => setForm((current) => ({ ...current, ...change }));
  const warning = colorWarning(form.color);

  return (
    <form action={formAction} className="space-y-5">
      <input type="hidden" name="workspaceId" value={workspaceId} />

      <div className="space-y-2">
        <label className="flex items-center gap-2 font-medium">
          <input
            type="checkbox"
            name="enabled"
            checked={form.enabled}
            onChange={(event) => set({ enabled: event.target.checked })}
            className="size-4 accent-zinc-900"
          />
          The widget is on
        </label>
        {form.enabled && !widget.enabled ? (
          <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
            <label className="flex items-start gap-2 font-medium">
              <input type="checkbox" name="confirmed" className="mt-0.5 size-4 accent-zinc-900" />
              Visitors will be able to read parts of these documents.
            </label>
            {documents.length > 0 ? (
              <ul className="max-h-40 list-disc space-y-0.5 overflow-y-auto pl-9" data-testid="public-documents">
                {documents.map((name, index) => (
                  <li key={index} className="break-words">
                    {name}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="pl-6">There are none yet, so the assistant can&apos;t answer anything.</p>
            )}
            <p className="pl-6">This also counts for documents you add later.</p>
          </div>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <label htmlFor="widget-name" className={labelClass}>
          Name
        </label>
        <input
          id="widget-name"
          name="name"
          required
          maxLength={MAX_NAME_CHARACTERS}
          value={form.name}
          onChange={(event) => set({ name: event.target.value })}
          className={inputClass}
        />
        <p className={hintClass}>Shown at the top of the chat, above the words &quot;AI assistant&quot;.</p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="widget-greeting" className={labelClass}>
          Greeting
        </label>
        <input
          id="widget-greeting"
          name="greeting"
          required
          maxLength={MAX_GREETING_CHARACTERS}
          value={form.greeting}
          onChange={(event) => set({ greeting: event.target.value })}
          className={inputClass}
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor="widget-color" className={labelClass}>
          Colour
        </label>
        <input
          id="widget-color"
          name="color"
          type="color"
          value={form.color}
          onChange={(event) => set({ color: event.target.value.toLowerCase() })}
          className="block h-10 w-20 cursor-pointer rounded-md border border-zinc-300 bg-white p-1"
        />
        {warning ? (
          <p role="status" className="text-sm text-amber-800" data-testid="color-warning">
            {warning}
          </p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <label htmlFor="widget-sites" className={labelClass}>
          Your websites
        </label>
        <textarea
          id="widget-sites"
          name="sites"
          rows={3}
          value={form.sites}
          onChange={(event) => set({ sites: event.target.value })}
          placeholder="https://www.shop.com"
          spellCheck={false}
          autoCapitalize="off"
          className={`${inputClass} font-mono`}
          aria-describedby="widget-sites-hint"
        />
        <p id="widget-sites-hint" className={hintClass}>
          One per line, {MAX_SITES} at most. The chat only opens on these. shop.com and www.shop.com are two different
          addresses, so add both if visitors use both. To try it on your own computer, add for example
          http://localhost:8080.
        </p>
      </div>

      <div className="space-y-2">
        <SubmitButton pendingText="Saving...">Save</SubmitButton>
        <FormMessage state={state} />
        <p className={hintClass}>
          The bubble on your website can take up to 10 minutes to show a change. The chat itself changes at once.
        </p>
      </div>
    </form>
  );
}

export function StartersForm({ workspaceId, starters }: { workspaceId: string; starters: Starter[] }) {
  const [state, formAction] = useActionState(saveStarters, IDLE);
  const positions = Array.from({ length: MAX_STARTERS }, (_, index) => index + 1);
  const saved = (position: number) => starters.find((starter) => starter.position === position);
  const [questions, setQuestions] = useState(() => positions.map((position) => saved(position)?.question ?? ""));

  return (
    <div className="space-y-6">
      <form action={formAction} className="space-y-3">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        {positions.map((position, index) => (
          <div key={position}>
            <label htmlFor={`question-${position}`} className="sr-only">
              Starter question {position}
            </label>
            <input
              id={`question-${position}`}
              name={`question-${position}`}
              maxLength={MAX_STARTER_CHARACTERS}
              value={questions[index]}
              onChange={(event) => setQuestions(questions.map((text, at) => (at === index ? event.target.value : text)))}
              placeholder={`Question ${position}`}
              className={inputClass}
            />
          </div>
        ))}
        <SubmitButton pendingText="Saving...">Save questions</SubmitButton>
        <FormMessage state={state} />
      </form>
      {starters.length > 0 ? (
        <ul className="space-y-4">
          {starters.map((starter) => (
            // A changed question starts again, without the last one's result.
            <StarterAnswer key={`${starter.position} ${starter.question}`} workspaceId={workspaceId} starter={starter} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** One starter question with its saved answer, or a button that asks for it. */
function StarterAnswer({ workspaceId, starter }: { workspaceId: string; starter: Starter }) {
  const router = useRouter();
  const [refusal, setRefusal] = useState<string | null>(null);
  const [transport] = useState(
    () =>
      // The same way as a question in the Playground. The database sees that
      // it is a starter question and keeps the answer.
      new DefaultChatTransport<ChatMessage>({
        api: "/api/chat",
        prepareSendMessagesRequest: () => ({ body: { workspaceId, conversationId: null, question: starter.question } }),
      }),
  );
  const { sendMessage, setMessages, status, error, clearError } = useChat<ChatMessage>({
    transport,
    onFinish: ({ message }) => {
      const outcome = message.parts.find((part) => part.type === "data-outcome")?.data;
      if (outcome && outcome.status !== "answered") {
        setRefusal(
          outcome.reason ? REFUSAL_TEXT[outcome.reason] : "The answer broke off half-way, so it was not kept.",
        );
      }
      setMessages([]);
      router.refresh();
    },
  });
  const busy = status === "submitted" || status === "streaming";

  return (
    <li className="space-y-1.5 border-l-2 border-zinc-200 pl-4" data-testid="starter-row">
      <p className="font-medium break-words">{starter.question}</p>
      {starter.answer !== null ? (
        <>
          <p className="text-sm whitespace-pre-wrap text-zinc-700" data-testid="starter-answer">
            {splitCitations(starter.answer, starter.sources.length).map((piece, index) =>
              piece.type === "text" ? piece.text : <sup key={index}>{piece.number}</sup>,
            )}
          </p>
          <p className="text-xs text-zinc-500">
            From {[...new Set(starter.sources.map((source) => source.documentName))].join(", ")}
          </p>
        </>
      ) : (
        <>
          <p className={hintClass}>No saved answer. The first visitor who clicks it waits for the AI model.</p>
          <button
            type="button"
            disabled={busy}
            className={buttonClass("secondary")}
            onClick={() => {
              setRefusal(null);
              clearError();
              void sendMessage({ text: starter.question });
            }}
          >
            {busy ? "Asking..." : "Get the answer"}
          </button>
          {refusal || error ? (
            <p role="alert" className="text-sm text-red-700">
              {refusal ? `The assistant said: "${refusal}"` : error?.message || "Something went wrong. Please try again."}
            </p>
          ) : null}
        </>
      )}
    </li>
  );
}
