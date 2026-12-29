import type { UIMessage } from "ai";
import type { RefusalReason } from "./reader";

// The shape of a chat on the page, and the words for each way an answer can
// end. Safe in browser components.

/** What is shown and saved about a source. Not the section's text: see the chat migration. */
export type Source = {
  number: number;
  sectionId: number;
  documentId: string;
  documentName: string;
  heading: string;
  pageStart: number | null;
  pageEnd: number | null;
};

/** The text behind a source, read when somebody clicks it. */
export type SourceText =
  | { status: "found"; content: string; url: string | null }
  /** The document was deleted or indexed again, so this exact section is gone. */
  | { status: "gone" }
  | { status: "error"; message: string };

export type Outcome = {
  status: "answered" | "incomplete" | "refused";
  reason: RefusalReason | null;
  /** Arrives once the answer is saved. */
  details?: AnswerDetails;
};

export type AnswerDetails = {
  /** The model's label, or null when none was asked. */
  model: string | null;
  neurons: number | null;
  firstWordMs: number | null;
  totalMs: number | null;
  bestSimilarity: number | null;
};

export type Step = { step: "rewriting" | "searching" } | { step: "reading"; sections: number };

export type ChatMessage = UIMessage<
  never,
  {
    /** What the server is doing right now. Not kept. */
    step: Step;
    /** The id of a chat that just started. Not kept. */
    conversation: { id: string };
    searchedFor: { text: string };
    sources: { sources: Source[] };
    outcome: Outcome;
  }
>;

const NOT_SURE = "I'm not sure. I couldn't find the answer in the help documents.";

export const REFUSAL_TEXT: Record<RefusalReason, string> = {
  low_score: NOT_SURE,
  not_covered: NOT_SURE,
  failed_check: NOT_SURE,
  too_long: "I'm not sure how to answer that briefly. Try asking about one part of it.",
  budget: "The demo has used up today's free AI allowance. It starts again at 00:00 UTC.",
  model_error: "The assistant is busy, try again in a minute.",
};

export const STOPPED_TEXT: Record<RefusalReason, string> = {
  low_score: "The answer stops here.",
  not_covered: "The answer stops here.",
  budget: "The answer stops here.",
  failed_check: "The answer stops here, because the next sentence had a figure that is not in the documents.",
  too_long: "The answer stops here, because it got too long.",
  model_error: "The answer stops here, because the connection to the AI model broke off.",
};

/** Why there is no answer, for the person testing the bot. Their customers never see this. */
export const REASON_LABELS: Record<RefusalReason, string> = {
  low_score: "No section was close enough to the question, so the model was not asked",
  not_covered: "The model read the sections and said they don't answer this",
  failed_check: "The answer didn't pass the checks on its sources and figures",
  too_long: "The answer reached the length limit",
  budget: "Today's budget is used up",
  model_error: "No AI model could be reached",
};

/**
 * "You can ask again tomorrow at 5:00 AM, your time." Made in the browser,
 * because only the browser knows the person's time zone.
 */
export function askAgainText(at: Date, now: Date = new Date(), timeZone?: string): string {
  const day = new Intl.DateTimeFormat("en", { dateStyle: "short", timeZone });
  const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", timeZone });
  // Every daily count starts again within 24 hours, so there are only two answers.
  return `You can ask again ${day.format(at) === day.format(now) ? "today" : "tomorrow"} at ${time.format(at)}, your time.`;
}

export function stepText(step: Step | null): string {
  if (step?.step === "rewriting") return "Reading the chat";
  if (step?.step === "reading") return `Reading ${step.sections} ${step.sections === 1 ? "section" : "sections"}`;
  return "Searching";
}

/** The text of a message, without its other parts. */
export function textOf(message: ChatMessage): string {
  return message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
}

export type TextPiece = { type: "text"; text: string } | { type: "citation"; number: number };

/**
 * Splits an answer into plain text and source numbers. The page renders text
 * as text, so a link, an image or HTML that a model writes stays harmless
 * characters. Bold marks are dropped, because models add them out of habit.
 */
export function splitCitations(text: string, sourceCount: number): TextPiece[] {
  return text
    .replaceAll("**", "")
    .split(/(\[\d+\])/)
    .flatMap((piece): TextPiece[] => {
      const number = Number(/^\[(\d+)\]$/.exec(piece)?.[1] ?? 0);
      if (number >= 1 && number <= sourceCount) return [{ type: "citation", number }];
      return piece ? [{ type: "text", text: piece }] : [];
    });
}
