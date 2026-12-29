"use client";

import { Fragment, useState } from "react";
import {
  type ChatMessage,
  type Outcome,
  REASON_LABELS,
  REFUSAL_TEXT,
  STOPPED_TEXT,
  type Source,
  splitCitations,
} from "@/lib/chat/messages";
import type { RefusalReason } from "@/lib/chat/reader";
import { describePages } from "@/lib/search/results";
import { type LoadSource, SourcePanel } from "./source-panel";

type Part = ChatMessage["parts"][number];
type DataOf<T extends Part["type"]> = Extract<Part, { type: T; data: unknown }>["data"];

function find<T extends Part["type"]>(message: ChatMessage, type: T): DataOf<T> | undefined {
  const part = message.parts.findLast((candidate) => candidate.type === type);
  return (part as { data: DataOf<T> } | undefined)?.data;
}

/** One answer, in the Playground and in the widget's chat window. */
export function Answer({
  message,
  loadSource,
  animate,
  refusalText = REFUSAL_TEXT,
}: {
  message: ChatMessage;
  /** Must stay the same function between renders. */
  loadSource: LoadSource;
  animate: boolean;
  refusalText?: Record<RefusalReason, string>;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const searchedFor = find(message, "data-searchedFor")?.text;
  const sources = find(message, "data-sources")?.sources ?? [];
  const outcome = find(message, "data-outcome");
  const sentences = message.parts.flatMap((part) => (part.type === "text" ? part.text : []));
  const openSource = sources.find((source) => source.number === open);
  const toggle = (number: number) => setOpen((current) => (current === number ? null : number));

  if (!searchedFor && sentences.length === 0 && !outcome) return null;
  return (
    <div className="max-w-[95%] space-y-2 text-sm" data-testid="answer" data-status={outcome?.status ?? "writing"}>
      {searchedFor ? (
        <p className="text-xs text-zinc-500" data-testid="searched-for">
          Searched for: {searchedFor}
        </p>
      ) : null}

      {sentences.length > 0 ? (
        <div className="leading-6 whitespace-pre-wrap text-zinc-900" data-testid="answer-text">
          {sentences.map((sentence, index) => (
            <Sentence key={index} text={sentence} sources={sources} open={open} onOpen={toggle} animate={animate} />
          ))}
        </div>
      ) : null}

      {outcome?.status === "refused" && outcome.reason ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-zinc-900" data-testid="refusal">
          {refusalText[outcome.reason]}
        </p>
      ) : null}
      {outcome?.status === "incomplete" && outcome.reason ? (
        <p className="text-xs text-amber-800" data-testid="stopped">
          {STOPPED_TEXT[outcome.reason]}
        </p>
      ) : null}

      {sources.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label="Sources">
          {sources.map((source) => (
            <li key={source.number}>
              <button
                type="button"
                onClick={() => toggle(source.number)}
                aria-expanded={open === source.number}
                data-testid="source"
                className={`rounded-md border px-2 py-1 text-left text-xs ${
                  open === source.number ? "border-zinc-900 bg-zinc-100" : "border-zinc-300 bg-white hover:bg-zinc-50"
                }`}
              >
                <span className="font-semibold">{source.number}</span> {describeSource(source)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {openSource ? (
        <SourcePanel key={openSource.sectionId} source={openSource} load={loadSource} onClose={() => setOpen(null)} />
      ) : null}

      {outcome?.details ? <Details reason={outcome.reason} details={outcome.details} /> : null}
    </div>
  );
}

function describeSource(source: Source): string {
  return [source.documentName, source.heading, describePages(source.pageStart, source.pageEnd)].filter(Boolean).join(" · ");
}

function Sentence({
  text,
  sources,
  open,
  onOpen,
  animate,
}: {
  text: string;
  sources: Source[];
  open: number | null;
  onOpen: (number: number) => void;
  animate: boolean;
}) {
  // The sentence is already complete and checked. The words only fade in one
  // after another; a screen reader gets all of it at once.
  let word = 0;
  return splitCitations(text, sources.length).map((piece, index) => {
    const delay = () => ({ animationDelay: `${word++ * 25}ms` });
    if (piece.type === "citation") {
      return (
        <button
          key={index}
          type="button"
          onClick={() => onOpen(piece.number)}
          aria-label={`Source ${piece.number}`}
          aria-expanded={open === piece.number}
          data-testid="citation"
          style={animate ? delay() : undefined}
          className={`mx-0.5 rounded bg-zinc-200 px-1 text-xs font-semibold text-zinc-800 hover:bg-zinc-300 ${animate ? "word-in" : ""}`}
        >
          {piece.number}
        </button>
      );
    }
    if (!animate) return <Fragment key={index}>{piece.text}</Fragment>;
    return piece.text.split(/(?<=\s)(?=\S)/).map((part, position) => (
      <span key={`${index}-${position}`} className="word-in" style={delay()}>
        {part}
      </span>
    ));
  });
}

/** For the person testing the bot: why it refused, how sure the search was, and what it used. Visitors don't get these. */
function Details({ reason, details }: { reason: Outcome["reason"]; details: NonNullable<Outcome["details"]> }) {
  const facts = [
    reason ? REASON_LABELS[reason] : null,
    details.bestSimilarity == null ? null : `Best match ${details.bestSimilarity.toFixed(2)}`,
    details.model ?? null,
    details.firstWordMs == null ? null : `First word after ${(details.firstWordMs / 1000).toFixed(1)} s`,
    details.neurons ? `${details.neurons.toFixed(1)} neurons` : null,
  ].filter((fact) => fact !== null);
  if (facts.length === 0) return null;
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-500" data-testid="details">
      {facts.map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
    </p>
  );
}
