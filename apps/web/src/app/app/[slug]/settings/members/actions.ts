"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { type ActionState, failure, success } from "@/lib/action-state";
import { MANAGER_ROLES, canChangeRole, canRemoveMember } from "@/lib/auth/permissions";
import { requireMembership } from "@/lib/auth/require-membership";
import { buildInviteEmail } from "@/lib/email/invite-email";
import { sendEmail } from "@/lib/email/send";
import { siteUrl } from "@/lib/env";
import { createInviteToken } from "@/lib/invites/token";
import { failureFrom, isFriendlyDatabaseError } from "@/lib/server-actions";
import {
  changeRoleSchema,
  firstError,
  inviteSchema,
  removeMemberSchema,
  revokeInviteSchema,
} from "@/lib/validation";

// Every action below follows the same steps:
//   1. Validate the form with Zod.
//   2. requireMembership(): is this person in the workspace, with a role
//      that allows this? (The server-side check. RLS checks again.)
//   3. Make the change as that person, so RLS applies.
//   4. Return a message for the form, or refresh the page.

export async function inviteMember(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = inviteSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    email: formData.get("email"),
    role: formData.get("role"),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, email, role } = parsed.data;

  try {
    const { user, supabase } = await requireMembership(workspaceId, MANAGER_ROLES);

    const { data: alreadyMember, error: memberError } = await supabase
      .from("workspace_members")
      .select("user_id, profiles!inner(email)")
      .eq("workspace_id", workspaceId)
      .eq("profiles.email", email)
      .maybeSingle();
    if (memberError) throw memberError;
    if (alreadyMember) return failure(`${email} is already a member of this workspace.`);

    // A new invite for the same email replaces the old one, so only the
    // newest link works.
    const { error: deleteError } = await supabase
      .from("workspace_invites")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("email", email);
    if (deleteError) throw deleteError;

    const { token, tokenHash } = createInviteToken();
    const { error: insertError } = await supabase.from("workspace_invites").insert({
      workspace_id: workspaceId,
      email,
      role,
      token_hash: tokenHash,
      invited_by: user.id,
    });
    if (insertError) throw insertError;

    const [{ data: workspace }, { data: inviter }] = await Promise.all([
      supabase.from("workspaces").select("name").eq("id", workspaceId).single(),
      supabase.from("profiles").select("display_name").eq("id", user.id).single(),
    ]);

    const link = siteUrl(`/invite/${token}`);
    const emailed = await sendEmail({
      to: email,
      ...buildInviteEmail({
        workspaceName: workspace?.name ?? "a workspace",
        inviterName: inviter?.display_name ?? "A teammate",
        role,
        link,
      }),
    });

    refresh();
    return success(
      emailed
        ? `Invite sent to ${email}. You can also copy the link below.`
        : `Invite created for ${email}, but email isn't set up. Copy the link below and send it yourself.`,
      { inviteLink: link },
    );
  } catch (error) {
    return failureFrom(error, "inviteMember");
  }
}

export async function revokeInvite(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = revokeInviteSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    inviteId: formData.get("inviteId"),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, inviteId } = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);
    const { error } = await supabase
      .from("workspace_invites")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("id", inviteId);
    if (error) throw error;

    refresh();
    return success("Invite revoked.");
  } catch (error) {
    return failureFrom(error, "revokeInvite");
  }
}

export async function changeRole(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = changeRoleSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    userId: formData.get("userId"),
    role: formData.get("role"),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, userId, role } = parsed.data;

  try {
    const { role: actorRole, supabase } = await requireMembership(workspaceId, MANAGER_ROLES);

    const { data: target, error: targetError } = await supabase
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", workspaceId)
      .eq("user_id", userId)
      .maybeSingle();
    if (targetError) throw targetError;
    if (!target) return failure("That person is no longer a member.");
    if (target.role === role) return success("No change needed.");
    if (!canChangeRole(actorRole, target.role, role)) {
      return failure("Your role can't make that change.");
    }

    const { data, error } = await supabase
      .from("workspace_members")
      .update({ role })
      .eq("workspace_id", workspaceId)
      .eq("user_id", userId)
      .select("user_id");
    if (isFriendlyDatabaseError(error)) return failure(error.message);
    if (error) throw error;
    if (data.length === 0) return failure("Your role can't make that change.");

    refresh();
    return success("Role updated.");
  } catch (error) {
    return failureFrom(error, "changeRole");
  }
}

/** Removes a member. When people remove themselves, that's leaving. */
export async function removeMember(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = removeMemberSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    userId: formData.get("userId"),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, userId } = parsed.data;

  let leftWorkspace = false;
  try {
    const { user, role: actorRole, supabase } = await requireMembership(workspaceId);
    const isSelf = user.id === userId;

    const { data: target, error: targetError } = await supabase
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", workspaceId)
      .eq("user_id", userId)
      .maybeSingle();
    if (targetError) throw targetError;
    if (!target) return failure("That person is no longer a member.");
    if (!canRemoveMember(actorRole, target.role, isSelf)) {
      return failure("Your role can't remove that member.");
    }

    const { data, error } = await supabase
      .from("workspace_members")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("user_id", userId)
      .select("user_id");
    if (isFriendlyDatabaseError(error)) return failure(error.message);
    if (error) throw error;
    if (data.length === 0) return failure("Your role can't remove that member.");

    if (!isSelf) {
      refresh();
      return success("Member removed.");
    }
    leftWorkspace = true;
  } catch (error) {
    return failureFrom(error, "removeMember");
  }

  // redirect() works by throwing, so it must run outside the try block above.
  if (leftWorkspace) redirect("/app");
  return success("Done.");
}
