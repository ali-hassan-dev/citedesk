"use server";

import { requireMembership } from "@/lib/auth/require-membership";
import { embedQuestion, toVectorText } from "@/lib/ingest/embed";
import { type SearchResult, SECTIONS_READ } from "@/lib/search/results";
import { failureFrom, isFriendlyDatabaseError } from "@/lib/server-actions";
import { firstError, searchSchema } from "@/lib/validation";

// Search, for every member of the workspace. It works the way the bot will
// find its sources in Stage 4: the question is turned into an embedding by
// our own ingest service, then one database function runs a meaning search,
// matches any codes or numbers in the question exactly, and merges the two
// lists. Without an embedding it matches the question's words instead.

export type SearchState =
  | { status: "idle"; query: string }
  | { status: "error"; message: string; query: string }
  | { status: "done"; query: string; results: SearchResult[]; keywordsOnly: boolean };

export async function searchSections(_previous: SearchState, formData: FormData): Promise<SearchState> {
  const query = typeof formData.get("query") === "string" ? String(formData.get("query")) : "";
  const parsed = searchSchema.safeParse({ workspaceId: formData.get("workspaceId"), query });
  if (!parsed.success) return { status: "error", message: firstError(parsed.error), query };
  const { workspaceId } = parsed.data;

  try {
    // Members only, checked before any work is done. The database checks
    // membership again and counts the search against the hourly limit.
    const { supabase } = await requireMembership(workspaceId);

    const embedded = await embedQuestion(parsed.data.query);
    const { data, error } = await supabase.rpc("search_chunks", {
      p_workspace_id: workspaceId,
      p_query_embedding: embedded ? toVectorText(embedded.embedding) : null,
      p_query_text: parsed.data.query,
      p_k: SECTIONS_READ,
    });
    if (isFriendlyDatabaseError(error)) return { status: "error", message: error.message, query };
    if (error) throw error;

    // Only what the page shows goes back to the browser.
    const results: SearchResult[] = data.map((row) => ({
      id: row.chunk_id,
      documentId: row.document_id,
      documentName: row.document_name,
      heading: row.heading,
      snippet: row.snippet,
      pageStart: row.page_start as number | null,
      pageEnd: row.page_end as number | null,
      similarity: row.similarity as number | null,
      keywordRank: row.keyword_rank as number | null,
      combinedScore: row.rrf_score,
    }));
    return { status: "done", query: parsed.data.query, results, keywordsOnly: embedded === null };
  } catch (error) {
    return { status: "error", message: failureFrom(error, "searchSections").message, query };
  }
}
