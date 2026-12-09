import "server-only";
import { getCurrentUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { WORKSPACE_ROLES, type WorkspaceRole, hasRole } from "./permissions";

/** A refusal we can show to the person as it is. */
export class AccessDeniedError extends Error {
  override name = "AccessDeniedError";
}

/**
 * The server-side check before every write. It confirms that the logged-in
 * user belongs to the workspace and holds one of the allowed roles, and
 * returns the user, their role, and a database client acting as them.
 *
 * RLS in the database enforces the same rules. Checking here as well means
 * a bug in one layer is caught by the other, and refusals get a clear
 * message instead of a silent "0 rows changed".
 */
export async function requireMembership(
  workspaceId: string,
  allowed: readonly WorkspaceRole[] = WORKSPACE_ROLES,
) {
  const user = await getCurrentUser();
  if (!user) {
    throw new AccessDeniedError("Your session has ended. Sign in again.");
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", workspaceId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    throw new AccessDeniedError("You are not a member of this workspace.");
  }
  if (!hasRole(data.role, allowed)) {
    throw new AccessDeniedError("Your role in this workspace doesn't allow that.");
  }

  return { user, role: data.role, supabase };
}
