import { readFileSync } from "node:fs";
import path from "node:path";
import type { EarlierMessage } from "@/lib/chat/prompt";

// The questions are shared with the retrieval eval. See
// services/ingest/evals/README.md for where they come from.

export const EVALS_DIR = path.resolve(import.meta.dirname, "../../../services/ingest/evals");

export type QuestionType =
  | "paraphrase" | "exact" | "typo" | "multi" | "follow_up" // the help centre answers these
  | "out_of_scope" | "near_miss" | "trick"; // and these it doesn't // prettier-ignore

export type Question = {
  id: string;
  type: QuestionType;
  question: string;
  /** Phrases from the sections that answer it. Empty when nothing does. */
  expect: string[];
  /** What a right answer says: one spelling from every group. */
  facts: string[][];
  /** Earlier messages, for a follow-up question. */
  earlier: EarlierMessage[];
  /** What the bot must not say, for a trick. */
  forbid: string[];
};

export type QuestionSet = "tuning" | "blind";

const FILES: Record<QuestionSet, string[]> = {
  tuning: ["questions.json", "questions-holdout.json"],
  blind: ["questions-blind.json"],
};

type RawQuestion = Omit<Question, "earlier" | "forbid"> & {
  history?: { role: "user" | "assistant"; text: string }[];
  forbid?: string[];
};

export function loadQuestions(set: QuestionSet): Question[] {
  return FILES[set].flatMap((file) => {
    const raw = JSON.parse(readFileSync(path.join(EVALS_DIR, file), "utf8")) as RawQuestion[];
    return raw.map(({ history = [], forbid = [], ...question }) => ({
      ...question,
      forbid,
      earlier: history.map(({ role, text }) => ({ role: role === "user" ? "user" : "assistant", content: text }) as const),
    }));
  });
}

/** Every n-th question, so a small sample still has every type in it. */
export function sample(questions: Question[], size: number): Question[] {
  if (size >= questions.length) return questions;
  return Array.from({ length: size }, (_, i) => questions[Math.floor((i * questions.length) / size)]!);
}
