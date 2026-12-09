"use server";

import { redirect } from "next/navigation";
import { type ActionState, failure } from "@/lib/action-state";
import { getCurrentUser } from "@/lib/auth/session";
import { looksLikeInviteToken } from "@/lib/invites/token";
import { failureFrom, isFriendlyDatabaseError } from "@/lib/server-actions";
import { createClient } from "@/lib/supabase/server";

/**
 * Accepts an invite. The database function accept_invite() does the real
 * checks (secret, expiry, matching email), adds the membership and deletes
 * the invite, all in one transaction.
 */
export async function acceptInvite(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const token = String(formData.get("token") ?? "");
  if (!looksLikeInviteToken(token)) return failure("This invite link is not valid.");

  const user = await getCurrentUser();
  if (!user) return failure("Your session has ended. Sign in again.");

  const supabase = await createClient();
  const { data: slug, error } = await supabase.rpc("accept_invite", { p_token: token });
  if (isFriendlyDatabaseError(error)) return failure(error.message);
  if (error || !slug) return failureFrom(error, "acceptInvite");

  redirect(`/app/${slug}`);
}
