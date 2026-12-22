import "server-only";
import { createClient } from "@/lib/supabase/server";
import { DOCUMENT_COLUMNS, type DocumentRow, toDocumentRow } from "./rows";

// Reads for the Documents page. They run as the logged-in user, so RLS
// returns only this workspace's documents, and only to its members.

export type DocumentUsage = {
  documentCount: number;
  totalBytes: number;
  maxDocuments: number;
  maxTotalBytes: number;
  maxUploadsPerHour: number;
  /** Sections in the search index, and the plan's limit. */
  sectionCount: number;
  maxSections: number;
};

export async function listDocuments(workspaceId: string): Promise<DocumentRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("documents")
    .select(DOCUMENT_COLUMNS)
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data.map(toDocumentRow);
}

export async function getDocumentUsage(workspaceId: string): Promise<DocumentUsage | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("document_usage", { p_workspace_id: workspaceId }).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    documentCount: data.document_count,
    totalBytes: data.total_bytes,
    maxDocuments: data.max_documents,
    maxTotalBytes: data.max_total_bytes,
    maxUploadsPerHour: data.max_uploads_per_hour,
    sectionCount: data.section_count,
    maxSections: data.max_sections,
  };
}
