// Search results as the page shows them. Safe in browser components.

/** The database marks matched words in a snippet with two private-use characters. */
const START = "\uE000";
const STOP = "\uE001";

/**
 * How many sections a search returns, and how many the bot reads. Chosen with
 * the retrieval eval, which counts the same number: HIT_AT in
 * services/ingest/evals/metrics.py.
 */
export const SECTIONS_READ = 8;

export type SnippetPart = { text: string; match: boolean };

/**
 * Splits a snippet into plain and highlighted parts. The page renders each
 * part as text, so nothing from a document is ever treated as HTML.
 */
export function parseSnippet(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let match = false;
  let text = "";
  for (const character of snippet) {
    if (character === START || character === STOP) {
      if (text) parts.push({ text, match });
      text = "";
      match = character === START;
      continue;
    }
    text += character;
  }
  if (text) parts.push({ text, match });
  return parts;
}

export type SearchResult = {
  id: number;
  documentId: string;
  documentName: string;
  heading: string;
  snippet: string;
  pageStart: number | null;
  pageEnd: number | null;
  /** Cosine similarity of meaning, 0 to 1. Null when only keywords matched. */
  similarity: number | null;
  /** Keyword relevance from ts_rank_cd. Null when only the meaning matched. */
  keywordRank: number | null;
  /** The two lists merged with Reciprocal Rank Fusion. */
  combinedScore: number;
};

export function describePages(start: number | null, end: number | null): string | null {
  if (start === null) return null;
  return end === null || end === start ? `Page ${start}` : `Pages ${start} to ${end}`;
}

export function scoreLabels(result: SearchResult): string[] {
  const labels = [
    result.similarity === null ? "Meaning match: none" : `Meaning match: ${result.similarity.toFixed(2)}`,
    result.keywordRank === null ? "Keyword match: none" : `Keyword match: ${result.keywordRank.toFixed(2)}`,
    `Combined: ${result.combinedScore.toFixed(4)}`,
  ];
  return labels;
}
