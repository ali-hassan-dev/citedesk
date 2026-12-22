"use server";

import { refresh } from "next/cache";
import { after } from "next/server";
import { type ActionState, failure, success } from "@/lib/action-state";
import { MANAGER_ROLES } from "@/lib/auth/permissions";
import { requireMembership } from "@/lib/auth/require-membership";
import { contentTypeFor, extensionOf } from "@/lib/documents/files";
import { ringDoorbell } from "@/lib/ingest/doorbell";
import { failureFrom, isFriendlyDatabaseError } from "@/lib/server-actions";
import { documentActionSchema, firstError, importPageSchema, startUploadSchema } from "@/lib/validation";

// How an upload works:
//   1. startUpload: the database checks the role and every limit and creates
//      the document ("uploading"). We return a signed upload URL for exactly
//      that document's path.
//   2. The browser sends the file straight to Storage with that URL, so the
//      file never passes through this server.
//   3. finishUpload: the database checks the file arrived, records its real
//      size and queues a job. After the response, the doorbell tells the
//      ingest service to start.
// Every action checks membership and role here first (requireMembership),
// then acts as the logged-in user, so RLS and the database check again.

export type StartUploadResult =
  | { ok: true; documentId: string; path: string; token: string; contentType: string }
  | { ok: false; message: string };

export type UploadStepResult = { ok: true } | { ok: false; message: string };

function asResult(state: ActionState): { ok: false; message: string } {
  return { ok: false, message: state.message };
}

export async function startUpload(input: { workspaceId: string; name: string; size: number }): Promise<StartUploadResult> {
  const parsed = startUploadSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstError(parsed.error) };
  const { workspaceId, name, size } = parsed.data;

  const extension = extensionOf(name);
  if (!extension) return { ok: false, message: "Only PDF, Markdown (.md) and text (.txt) files can be added." };
  // Decided here from the extension, never from what the browser reports.
  const contentType = contentTypeFor(extension);

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);

    const { data: started, error } = await supabase
      .rpc("start_document_upload", {
        p_workspace_id: workspaceId,
        p_name: name,
        p_extension: extension,
        p_content_type: contentType,
        p_size_bytes: size,
      })
      .single();
    if (isFriendlyDatabaseError(error)) return { ok: false, message: error.message };
    if (error) throw error;

    // Created with the user's own session, so Storage applies the upload
    // rule: an owner or admin, uploading to the path of a pending document.
    // The URL stays valid for 2 hours.
    const { data: signed, error: signError } = await supabase.storage
      .from("documents")
      .createSignedUploadUrl(started.storage_path);
    if (signError) throw signError;

    return { ok: true, documentId: started.document_id, path: signed.path, token: signed.token, contentType };
  } catch (error) {
    return asResult(failureFrom(error, "startUpload"));
  }
}

export async function finishUpload(input: { workspaceId: string; documentId: string }): Promise<UploadStepResult> {
  const parsed = documentActionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstError(parsed.error) };
  const { workspaceId, documentId } = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);
    const { data: jobId, error } = await supabase.rpc("queue_document", { p_document_id: documentId });
    if (isFriendlyDatabaseError(error)) return { ok: false, message: error.message };
    if (error) throw error;

    // No job means the database already failed the document (for example,
    // the stored file is over 10 MB). Its status shows the reason.
    if (jobId) after(() => ringDoorbell(jobId));
    return { ok: true };
  } catch (error) {
    return asResult(failureFrom(error, "finishUpload"));
  }
}

/**
 * Adds a web page by its address. This server never contacts that address:
 * the ingest service does, after its own checks, so a page we can't read
 * shows up in the list as Failed with the reason.
 */
export async function importWebPage(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = importPageSchema.safeParse({ workspaceId: formData.get("workspaceId"), url: formData.get("url") });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, url } = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);
    const { data: imported, error } = await supabase
      .rpc("import_web_page", { p_workspace_id: workspaceId, p_url: url })
      .single();
    if (isFriendlyDatabaseError(error)) return failure(error.message);
    if (error) throw error;

    after(() => ringDoorbell(imported.job_id));
    refresh();
    return success("Page added. Fetching it now.");
  } catch (error) {
    return failureFrom(error, "importWebPage");
  }
}

export async function retryDocument(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = documentActionSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    documentId: formData.get("documentId"),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, documentId } = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);
    const { data: jobId, error } = await supabase.rpc("retry_document", { p_document_id: documentId });
    if (isFriendlyDatabaseError(error)) return failure(error.message);
    if (error) throw error;

    after(() => ringDoorbell(jobId));
    refresh();
    return success("Trying again.");
  } catch (error) {
    return failureFrom(error, "retryDocument");
  }
}

export async function reindexDocument(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = documentActionSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    documentId: formData.get("documentId"),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, documentId } = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);
    // The database checks the role, the hourly upload limit and this month's
    // indexing budget. The current sections stay searchable until the new
    // ones are ready, then are swapped out in one step.
    const { data: jobId, error } = await supabase.rpc("reindex_document", { p_document_id: documentId });
    if (isFriendlyDatabaseError(error)) return failure(error.message);
    if (error) throw error;

    after(() => ringDoorbell(jobId));
    refresh();
    return success("Indexing again.");
  } catch (error) {
    return failureFrom(error, "reindexDocument");
  }
}

export async function deleteDocument(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = documentActionSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    documentId: formData.get("documentId"),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, documentId } = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);
    // The database queues the stored file for removal; the next sweep deletes it.
    const { data, error } = await supabase
      .from("documents")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("id", documentId)
      .select("id");
    if (error) throw error;
    if (data.length === 0) return failure("That document is already gone.");

    refresh();
    return success("Document deleted.");
  } catch (error) {
    return failureFrom(error, "deleteDocument");
  }
}
