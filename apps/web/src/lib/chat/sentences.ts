// Cuts a stream of text into sentences, so each one can be checked before
// anyone sees it. Joined together again, the pieces are exactly the text.

const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|approx|incl|excl|max|min|vs|mr|mrs|ms|dr|st)\.$/i;
// The end of a sentence: . ! or ?, then closing quotes or brackets, then any
// source numbers such as [2], then a space.
const ENDING = /[.!?\u2026]["'\u2019\u201D)*]*(?: ?\[[\d, ]+\])*\s+/g;

function findEnd(text: string): number {
  const newline = text.indexOf("\n", text.search(/\S/));
  ENDING.lastIndex = 0;
  for (let match = ENDING.exec(text); match; match = ENDING.exec(text)) {
    const end = match.index + match[0].length;
    if (newline !== -1 && match.index > newline) break;
    const next = text[end];
    // The next character isn't here yet. It could still be a source number.
    if (next === undefined && !match[0].includes("\n")) break;
    const upToDot = text.slice(0, match.index + 1);
    const goesOn =
      next !== undefined &&
      !match[0].includes("\n") &&
      (next === "[" || /\p{Ll}/u.test(next) || ABBREVIATION.test(upToDot) || /(?:^|\n)\s*\d{1,2}\.$/.test(upToDot) || (/\bno\.$/i.test(upToDot) && /\d/.test(next)));
    if (!goesOn) return end;
  }
  return newline === -1 || !/\S/.test(text) ? -1 : newline + 1;
}

export class SentenceReader {
  private rest = "";

  /** Adds text and returns the sentences that are now complete. */
  push(text: string): string[] {
    this.rest += text;
    const sentences: string[] = [];
    for (let end = findEnd(this.rest); end > 0; end = findEnd(this.rest)) {
      sentences.push(this.rest.slice(0, end));
      this.rest = this.rest.slice(end);
    }
    return sentences;
  }

  /** What is left when the text is complete. */
  finish(): string {
    const rest = this.rest;
    this.rest = "";
    return rest;
  }
}
