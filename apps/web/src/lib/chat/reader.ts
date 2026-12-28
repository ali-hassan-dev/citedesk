import { type KnownFigures, knownFigures, unknownFigures } from "./figures";
import type { PromptSection } from "./prompt";
import { SentenceReader } from "./sentences";

// Reads what the model writes and decides what people get to see. Nothing is
// shown and then taken back: a sentence is released only after it passed.
//
//   1. The first line has to name real sections: "SOURCES: 2, 4".
//   2. Every sentence after it is held until it is complete, then its figures
//      are looked up in the sections the first line named.

export type RefusalReason = "low_score" | "not_covered" | "failed_check" | "budget" | "too_long" | "model_error";

export type Release =
  /** The sections the answer uses, as positions in the list the model got. Sent once, before the first sentence. */
  | { type: "cited"; sections: number[] }
  /** A sentence that passed. */
  | { type: "text"; text: string }
  /** Nothing was shown, and nothing will be. */
  | { type: "refused"; reason: RefusalReason }
  /** The rest of the answer won't be shown. What was shown stays. */
  | { type: "stopped"; reason: RefusalReason };

export type Verdict = { status: "answered"; reason: null } | { status: "refused" | "incomplete"; reason: RefusalReason };

const LONGEST_FIRST_LINE = 200;
const SOURCES_LINE = /^[\s*_#>`-]*sources?[\s*_]*:[\s*_]*(none|[[\](){}\d\s,;&]+|[[\](){}\d\s,;&]+(?:and[[\](){}\d\s,;&]+)+)[\s.*_`]*$/i;

/**
 * Reads "SOURCES: 2, 4". Returns the numbers that exist, in order and
 * without repeats; an empty list for "none"; and null for anything else,
 * including a line where every number is made up.
 */
export function readSourcesLine(line: string, sectionCount: number): number[] | null {
  const list = SOURCES_LINE.exec(line)?.[1];
  if (list === undefined) return null;
  if (/none/i.test(list)) return [];
  const claimed = [...new Set((list.match(/\d+/g) ?? []).map(Number))];
  const real = claimed.filter((number) => number >= 1 && number <= sectionCount);
  return real.length > 0 ? real : null;
}

/** Turns the model's section numbers into the numbers on the page: 1, 2, 3 in the order it named them. */
export function renumber(sentence: string, cited: number[]): string {
  return sentence
    .replace(/\u3010(\d+)\u3011/g, "[$1]")
    .replace(/( ?)\[(\d+(?:, ?\d+)*)\]/g, (_match, space: string, list: string) => {
      const shown = [...new Set(list.split(",").map((number) => cited.indexOf(Number(number)) + 1))].filter((n) => n > 0);
      return shown.length > 0 ? space + shown.map((n) => `[${n}]`).join("") : "";
    });
}

export class AnswerReader {
  verdict: Verdict | null = null;
  shownText = "";
  /** Figures the check could not find, also when the check only watches. */
  readonly unknownFigures: string[] = [];

  private firstLine: string | null = "";
  private cited: number[] = [];
  private known: KnownFigures | null = null;
  private readonly sentences = new SentenceReader();

  constructor(
    private readonly sections: PromptSection[],
    private readonly options: { checkFigures: boolean },
  ) {}

  get citedSections(): number[] {
    return this.shownText ? this.cited : [];
  }

  /** Takes the next piece of text and returns what may be shown now. */
  push(text: string): Release[] {
    if (this.verdict) return [];
    if (this.firstLine === null) return this.release(this.sentences.push(text));

    this.firstLine = (this.firstLine + text).trimStart();
    const end = this.firstLine.indexOf("\n");
    if (end === -1) return this.firstLine.length > LONGEST_FIRST_LINE ? this.end("failed_check") : [];
    const rest = this.firstLine.slice(end + 1);
    const refusal = this.readFirstLine(this.firstLine.slice(0, end));
    return refusal ?? (rest ? this.push(rest) : []);
  }

  /**
   * Call this when the model is done. Only "stop" means it finished by
   * itself. "length" means the output limit cut it off, which counts as a
   * failure: the missing part could be the one that matters.
   */
  finish(finishReason: string): Release[] {
    if (this.verdict) return [];
    if (finishReason === "length") return this.end("too_long");
    if (finishReason !== "stop") return this.end("model_error");

    if (this.firstLine !== null) {
      const refusal = this.readFirstLine(this.firstLine);
      if (refusal) return refusal;
    }
    const releases = this.release([this.sentences.finish()]);
    if (this.verdict) return releases;
    // It named its sources and then said nothing.
    if (!this.shownText.trim()) return this.end("failed_check");
    this.verdict = { status: "answered", reason: null };
    return releases;
  }

  /** Ends the answer here. What was shown stays, and if nothing was, it is a refusal. */
  end(reason: RefusalReason): Release[] {
    if (this.verdict) return [];
    const type = this.shownText ? "stopped" : "refused";
    this.verdict = { status: type === "stopped" ? "incomplete" : "refused", reason };
    return [{ type, reason }];
  }

  private readFirstLine(line: string): Release[] | null {
    const cited = readSourcesLine(line, this.sections.length);
    if (cited === null) return this.end("failed_check");
    if (cited.length === 0) return this.end("not_covered");
    this.cited = cited;
    this.known = knownFigures(
      cited.map((number) => {
        const section = this.sections[number - 1]!;
        return `${section.documentName}\n${section.heading}\n${section.content}`;
      }),
    );
    this.firstLine = null;
    return null;
  }

  private release(sentences: string[]): Release[] {
    const releases: Release[] = [];
    for (const sentence of sentences) {
      if (this.verdict) break;
      const unknown = unknownFigures(sentence, this.known!);
      this.unknownFigures.push(...unknown);
      if (unknown.length > 0 && this.options.checkFigures) {
        releases.push(...this.end("failed_check"));
        break;
      }
      let text = renumber(sentence, this.cited);
      if (!this.shownText) {
        text = text.trimStart();
        if (!text) continue;
        releases.push({ type: "cited", sections: this.cited });
      }
      if (!text) continue;
      this.shownText += text;
      releases.push({ type: "text", text });
    }
    return releases;
  }
}
