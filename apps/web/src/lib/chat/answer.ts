import "server-only";
import { generateText, streamText } from "ai";
import type { Source } from "./messages";
import { CALL_LIMITS, type TokenUse, costOf, largestCall, neuronsToReserve } from "./models";
import { type EarlierMessage, ANSWER_INSTRUCTIONS, REWRITE_INSTRUCTIONS, answerPrompt, rewritePrompt } from "./prompt";
import { type ReadyModel, describeFailure, judgeFailure } from "./provider";
import { AnswerReader, type RefusalReason, type Verdict } from "./reader";

// One question, from start to finish: rewrite it if it follows on from
// earlier messages, search, check the score, ask the model, and release the
// answer sentence by sentence. The Playground and the answer test both run
// this code, so the test measures what people get.

/**
 * Below this meaning match the bot refuses without asking the model. On 92
 * test questions it stopped 0 of 70 that have an answer and 6 of 12 about
 * something else entirely. See docs/decisions/0008.
 */
export const SCORE_FLOOR = 0.5;

/**
 * Stops an answer at the first figure its sources don't contain. False alarms
 * on the tuning questions are rare. The count is in docs/decisions/0008.
 */
export const CHECK_FIGURES = true;

const LONGEST_QUESTION = 500;
/** Extra room when the answer test lets a model think. */
const THINKING_TOKENS = 2000;
/**
 * How long a model gets. Gemma's first word usually takes 1 or 2 seconds, so
 * after 6 silent ones the backup is the faster way to an answer.
 *
 * We time the first word ourselves. The AI SDK has a limit for it too
 * (firstChunkMs), but it only starts once the server begins to reply, and
 * Cloudflare doesn't begin until the first word is ready.
 */
export const TIMEOUTS = {
  rewrite: { totalMs: 6_000 },
  answer: { firstWordMs: 6_000, chunkMs: 6_000, totalMs: 30_000 },
};

export type FoundSection = {
  id: number;
  documentId: string;
  documentName: string;
  heading: string;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  /** Meaning match, 0 to 1. */
  similarity: number | null;
  /** The section contains a code or number from the question, exactly. */
  exactMatch: boolean;
};

export type SearchOutcome = {
  sections: FoundSection[];
  /** False when the embedding service couldn't be reached and only words were matched. */
  searchedByMeaning: boolean;
};

export type AnswerEvent =
  | { type: "step"; step: "rewriting" | "searching" }
  | { type: "step"; step: "reading"; sections: number }
  | { type: "searched_for"; text: string }
  | { type: "sources"; sources: Source[] }
  | { type: "text"; text: string }
  /** Sent as soon as it is known, before the token counts arrive. */
  | { type: "ended"; status: "refused" | "incomplete"; reason: RefusalReason };

export type AnswerResult = {
  status: Verdict["status"];
  reason: RefusalReason | null;
  content: string;
  searchedFor: string | null;
  sources: Source[];
  /** The model that wrote the answer. Null when none was asked. */
  model: string | null;
  tokens: TokenUse;
  /** When a call broke off, nobody knows what it used. It then counts as the most it could have used. */
  neurons: number;
  /** Null when a call broke off. */
  costUsd: number | null;
  bestSimilarity: number | null;
  firstWordMs: number | null;
  totalMs: number;
  /** Figures the check could not find in the cited sections. For the answer test. */
  unknownFigures: string[];
};

export type AnswerOptions = {
  question: string;
  /** Earlier messages in this chat, oldest first, from the database. */
  earlier: EarlierMessage[];
  search: (question: string) => Promise<SearchOutcome>;
  /** Best first. The next one steps in when one fails. */
  models: ReadyModel[];
  /**
   * Asks the database to reserve this many neurons for the question, all calls
   * together. False when today's budget has no room. It is only called when a
   * question needs more than neuronsToReserve() gave its first model.
   */
  reserve?: (neurons: number) => Promise<boolean>;
  checkFigures?: boolean;
  thinking?: boolean;
  /** Multiplies every time limit. Only the answer test waits longer than people do. */
  patience?: number;
  /** When the question arrived, in performance.now() time. */
  startedAt?: number;
};

function longer<Limits extends Record<string, number>>(limits: Limits, factor: number): Limits {
  return Object.fromEntries(Object.entries(limits).map(([name, ms]) => [name, ms * factor])) as Limits;
}

type Call = keyof typeof CALL_LIMITS;
type MakeRoom = (candidate: ReadyModel, call: Call) => Promise<RefusalReason | null>;

/** Adds up tokens and cost over every call one question needs. */
class Meter {
  readonly tokens: TokenUse = { input: 0, output: 0, thinking: 0 };
  neurons = 0;
  usd = 0;
  complete = true;

  add({ info }: ReadyModel, call: Call, usage: ModelUsage): void {
    if (usage.inputTokens === undefined || usage.outputTokens === undefined) return this.addUnknown(info, call);
    const use = {
      input: usage.inputTokens,
      output: usage.outputTokens,
      thinking: usage.outputTokenDetails?.reasoningTokens ?? 0,
    };
    const cost = costOf(info, use);
    this.tokens.input += use.input;
    this.tokens.output += use.output;
    this.tokens.thinking += use.thinking;
    this.neurons += cost.neurons;
    this.usd += cost.usd;
  }

  /**
   * A failed call. When the provider answered with an error, it used nothing.
   * When it was silent or the connection broke ("HTTP none"), nobody knows.
   */
  addFailure({ info }: ReadyModel, call: Call, error: unknown): void {
    if (!/^HTTP \d/.test(describeFailure(error))) this.addUnknown(info, call);
  }

  private addUnknown(model: ReadyModel["info"], call: Call): void {
    this.neurons += largestCall(model, call).neurons;
    this.complete = false;
  }
}

type ModelUsage = {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  outputTokenDetails?: { reasoningTokens?: number | undefined };
};

export async function* answerQuestion(options: AnswerOptions): AsyncGenerator<AnswerEvent, AnswerResult> {
  const { question, earlier, search, models, thinking = false, checkFigures = CHECK_FIGURES, patience = 1 } = options;
  const startedAt = options.startedAt ?? performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const meter = new Meter();
  // A model that failed is not asked again for the same question.
  const candidates = [...models];

  // Before every call: is what was used so far, plus the most this call can
  // use, reserved? Normally yes. The backup needs more, so then we ask.
  // Returns why the call can't be made, or null when it can.
  let reserved = models[0] ? neuronsToReserve(models[0].info) : 0;
  const makeRoom: MakeRoom = async (candidate, call) => {
    const needed = Math.ceil(meter.neurons + largestCall(candidate.info, call).neurons);
    if (needed <= reserved || !options.reserve) return null;
    try {
      if (!(await options.reserve(needed))) return "budget";
    } catch (error) {
      console.error("[chat] Could not reserve enough for the backup model.", error);
      return "model_error";
    }
    reserved = needed;
    return null;
  };

  let searchedFor: string | null = null;
  let bestSimilarity: number | null = null;
  let firstWordMs: number | null = null;
  let sources: Source[] = [];

  const result = (verdict: Verdict, extra: Partial<AnswerResult> = {}): AnswerResult => ({
    status: verdict.status,
    reason: verdict.reason,
    content: "",
    searchedFor,
    sources,
    model: null,
    tokens: meter.tokens,
    neurons: meter.neurons,
    costUsd: meter.complete ? meter.usd : null,
    bestSimilarity,
    firstWordMs,
    totalMs: elapsed(),
    unknownFigures: [],
    ...extra,
  });

  const refuse = function* (reason: RefusalReason): Generator<AnswerEvent, AnswerResult> {
    yield { type: "ended", status: "refused", reason };
    return result({ status: "refused", reason });
  };

  if (models.length === 0) {
    console.error("[chat] No chat model is set up. See CLOUDFLARE_ACCOUNT_ID in .env.example.");
    return yield* refuse("model_error");
  }

  // 1. "What about for tents?" finds nothing. Make it a complete question.
  let complete = question;
  if (earlier.length > 0) {
    yield { type: "step", step: "rewriting" };
    const rewritten = await rewrite(question, earlier, candidates, { thinking, patience, makeRoom }, meter);
    if (rewritten.refused) return yield* refuse(rewritten.refused);
    if (rewritten.text && rewritten.text !== question) {
      complete = rewritten.text;
      searchedFor = rewritten.text;
      yield { type: "searched_for", text: rewritten.text };
    }
  }

  // 2. Find the sections, and refuse if even the best one is far off.
  yield { type: "step", step: "searching" };
  let found: SearchOutcome;
  try {
    found = await search(complete);
  } catch (error) {
    console.error("[chat] The search failed.", error);
    return yield* refuse("model_error");
  }
  const { sections, searchedByMeaning } = found;
  const scores = sections.flatMap((section) => section.similarity ?? []);
  bestSimilarity = scores.length > 0 ? Math.max(...scores) : null;
  if (sections.length === 0) return yield* refuse("low_score");
  // Without embeddings there is no score to check, so the model's first line
  // decides alone. A code found exactly, such as a part number, always counts.
  const closeEnough =
    !searchedByMeaning || (bestSimilarity ?? 0) >= SCORE_FLOOR || sections.some((section) => section.exactMatch);
  if (!closeEnough) return yield* refuse("low_score");

  // 3. Ask the model. The next one steps in only while nothing is shown yet.
  yield { type: "step", step: "reading", sections: sections.length };
  let reader: AnswerReader;
  let used: ReadyModel;
  for (;;) {
    used = candidates[0]!;
    reader = new AnswerReader(sections, { checkFigures });
    const noRoom = await makeRoom(used, "answer");
    if (noRoom) return yield* refuse(noRoom);
    const { firstWordMs: silenceMs, ...timeout } = longer(TIMEOUTS.answer, patience);
    const silence = new AbortController();
    const silenceTimer = setTimeout(
      () => silence.abort(new DOMException("The model said nothing in time.", "TimeoutError")),
      silenceMs,
    );
    try {
      const stream = streamText({
        model: used.model,
        instructions: ANSWER_INSTRUCTIONS,
        prompt: answerPrompt(complete, sections),
        maxOutputTokens: CALL_LIMITS.answer.output + (thinking ? THINKING_TOKENS : 0),
        temperature: used.temperature,
        providerOptions: used.providerOptions,
        maxRetries: 0,
        abortSignal: silence.signal,
        timeout,
        onError: () => {}, // handled below, without logging the prompt
      });

      let finishReason: string | null = null;
      for await (const part of stream.stream) {
        if (part.type === "text-delta" || part.type === "reasoning-delta") clearTimeout(silenceTimer);
        if (part.type === "error") throw part.error;
        if (part.type === "abort") throw new DOMException("The model took too long.", "TimeoutError");
        if (part.type === "finish") {
          finishReason = part.finishReason;
          meter.add(used, "answer", part.totalUsage);
        }
        // After a refusal the rest is only read for its token counts.
        const releases =
          part.type === "text-delta" ? reader.push(part.text) : part.type === "finish" ? reader.finish(part.finishReason) : [];
        for (const release of releases) {
          if (release.type === "cited") {
            sources = release.sections.map((number, position) => toSource(sections[number - 1]!, position + 1));
            yield { type: "sources", sources };
          } else if (release.type === "text") {
            firstWordMs ??= elapsed();
            yield release;
          } else {
            yield { type: "ended", status: release.type === "refused" ? "refused" : "incomplete", reason: release.reason };
          }
        }
      }
      if (finishReason === null) throw new Error("The model's answer broke off.");
      break;
    } catch (error) {
      meter.addFailure(used, "answer", error);
      const judgement = judgeFailure(error);
      console.error(`[chat] ${used.info.id} failed (${describeFailure(error)}).`);
      if (reader.verdict) break; // Already refused or stopped. Only the token counts are missing.
      if (candidates.length > 1 && judgement === "switch" && !reader.shownText) {
        candidates.shift();
        continue;
      }
      for (const release of reader.end(judgement === "budget" ? "budget" : "model_error")) {
        if (release.type === "refused") yield { type: "ended", status: "refused", reason: release.reason };
        if (release.type === "stopped") yield { type: "ended", status: "incomplete", reason: release.reason };
      }
      break;
    } finally {
      clearTimeout(silenceTimer);
    }
  }

  return result(reader.verdict ?? { status: "refused", reason: "model_error" }, {
    content: reader.shownText.trimEnd(),
    model: used.info.id,
    unknownFigures: reader.unknownFigures,
  });
}

/** The complete question, or no text to search with the message as it is. */
async function rewrite(
  question: string,
  earlier: EarlierMessage[],
  candidates: ReadyModel[],
  { thinking, patience, makeRoom }: { thinking: boolean; patience: number; makeRoom: MakeRoom },
  meter: Meter,
): Promise<{ text?: string | null; refused?: RefusalReason }> {
  for (;;) {
    const candidate = candidates[0]!;
    const noRoom = await makeRoom(candidate, "rewrite");
    if (noRoom) return { refused: noRoom };
    try {
      const { text, usage, finishReason } = await generateText({
        model: candidate.model,
        instructions: REWRITE_INSTRUCTIONS,
        prompt: rewritePrompt(question, earlier),
        maxOutputTokens: CALL_LIMITS.rewrite.output + (thinking ? THINKING_TOKENS : 0),
        temperature: candidate.temperature,
        providerOptions: candidate.providerOptions,
        maxRetries: 0,
        timeout: longer(TIMEOUTS.rewrite, patience),
      });
      meter.add(candidate, "rewrite", usage);
      return { text: finishReason === "stop" ? cleanRewrite(text) : null };
    } catch (error) {
      meter.addFailure(candidate, "rewrite", error);
      console.error(`[chat] ${candidate.info.id} could not rewrite a question (${describeFailure(error)}).`);
      const judgement = judgeFailure(error);
      if (judgement === "budget") return { refused: "budget" };
      // With no other model left, search with the message as it is.
      if (judgement === "stop" || candidates.length === 1) return {};
      candidates.shift();
    }
  }
}

/** One line, without quotes around it, and short enough to search with. Otherwise null. */
export function cleanRewrite(text: string): string | null {
  const line = text.trim().replace(/^["'\u201C]+|["'\u201D]+$/g, "").trim();
  return line && !line.includes("\n") && line.length <= LONGEST_QUESTION ? line : null;
}

function toSource(section: FoundSection, number: number): Source {
  return {
    number,
    sectionId: section.id,
    documentId: section.documentId,
    documentName: section.documentName,
    heading: section.heading,
    pageStart: section.pageStart,
    pageEnd: section.pageEnd,
  };
}
