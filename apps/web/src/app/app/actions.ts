"use server";

import { redirect } from "next/navigation";
import { type ActionState, failure } from "@/lib/action-state";
import { getCurrentUser } from "@/lib/auth/session";
import { failureFrom } from "@/lib/server-actions";
import { createClient } from "@/lib/supabase/server";
import { firstError, workspaceNameSchema } from "@/lib/validation";

/**
 * Creates a workspace with the caller as its owner. The database function
 * create_workspace() does both steps in one transaction and picks a free
 * URL slug.
 */
export async function createWorkspace(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = workspaceNameSchema.safeParse(formData.get("name"));
  if (!parsed.success) return failure(firstError(parsed.error));

  const user = await getCurrentUser();
  if (!user) return failure("Your session has ended. Sign in again.");

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_workspace", { p_name: parsed.data });
  if (error || !data) return failureFrom(error, "createWorkspace");

  redirect(`/app/${data.slug}`);
}
