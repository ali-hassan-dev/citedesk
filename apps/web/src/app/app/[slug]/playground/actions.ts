"use server";

import { refresh } from "next/cache";
import { type ActionState, failure, success } from "@/lib/action-state";
import { requireMembership } from "@/lib/auth/require-membership";
import { failureFrom } from "@/lib/server-actions";
import { deleteChatSchema, firstError, readSourceSchema } from "@/lib/validation";

export type SourceText =
  | { status: "found"; content: string; url: string | null }
  /** The document was deleted or indexed again, so this exact section is gone. */
  | { status: "gone" }
  | { status: "error"; message: string };

/**
 * The text behind a source, read when somebody clicks it. Answers keep only
 * the document's name, heading and pages, so a deleted document's text can't
 * be read here any more.
 */
export async function readSource(input: { workspaceId: string; documentId: string; sectionId: number }): Promise<SourceText> {
  const parsed = readSourceSchema.safeParse(input);
  if (!parsed.success) return { status: "error", message: firstError(parsed.error) };
  const { workspaceId, documentId, sectionId } = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId);
    const { data, error } = await supabase
      .from("document_chunks")
      .select("content, documents!inner(source_url)")
      .eq("workspace_id", workspaceId)
      .eq("document_id", documentId)
      .eq("id", sectionId)
      .maybeSingle();
    if (error) throw error;
    return data ? { status: "found", content: data.content, url: data.documents.source_url } : { status: "gone" };
  } catch (error) {
    return { status: "error", message: failureFrom(error, "readSource").message };
  }
}

export async function deleteChat(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = deleteChatSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    conversationId: formData.get("conversationId"),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, conversationId } = parsed.data;

  try {
    const { user, supabase } = await requireMembership(workspaceId);
    const { data, error } = await supabase
      .from("conversations")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("created_by", user.id)
      .eq("id", conversationId)
      .select("id");
    if (error) throw error;
    if (data.length === 0) return failure("That chat is already gone.");
    refresh();
    return success("Chat deleted.");
  } catch (error) {
    return failureFrom(error, "deleteChat");
  }
}
