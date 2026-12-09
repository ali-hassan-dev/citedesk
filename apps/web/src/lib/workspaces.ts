import "server-only";
import { cache } from "react";
import { getCurrentUser } from "@/lib/auth/session";
import type { WorkspaceRole } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";

// Reads for the dashboard. Every query runs as the logged-in user, so RLS
// decides what comes back: other workspaces' rows are simply not there.

export type WorkspaceSummary = {
  id: string;
  name: string;
  slug: string;
  plan: string;
  role: WorkspaceRole;
};

export type Member = {
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  joinedAt: string;
};

export type PendingInvite = {
  id: string;
  email: string;
  role: WorkspaceRole;
  expiresAt: string;
  expired: boolean;
};

/** Every workspace the logged-in user belongs to, sorted by name. */
export async function listMyWorkspaces(): Promise<WorkspaceSummary[]> {
  const user = await getCurrentUser();
  if (!user) return [];

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspace_members")
    .select("role, workspaces(id, name, slug, plan)")
    .eq("user_id", user.id);
  if (error) throw error;

  return data
    .flatMap((row) => (row.workspaces ? [{ ...row.workspaces, role: row.role }] : []))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The workspace with this slug, with the user's role in it, or null when it
 * doesn't exist or the user isn't a member. Both cases look the same on
 * purpose, so nobody can probe which workspace names exist.
 */
export const getWorkspaceBySlug = cache(async (slug: string): Promise<WorkspaceSummary | null> => {
  const user = await getCurrentUser();
  if (!user) return null;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspaces")
    .select("id, name, slug, plan, workspace_members!inner(role)")
    .eq("slug", slug)
    .eq("workspace_members.user_id", user.id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const role = data.workspace_members[0]?.role;
  if (!role) return null;
  return { id: data.id, name: data.name, slug: data.slug, plan: data.plan, role };
});

export async function listMembers(workspaceId: string): Promise<Member[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspace_members")
    .select("user_id, role, created_at, profiles(email, display_name)")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: true });
  if (error) throw error;

  return data.map((row) => ({
    userId: row.user_id,
    email: row.profiles?.email ?? "",
    displayName: row.profiles?.display_name ?? "Unknown",
    role: row.role,
    joinedAt: row.created_at,
  }));
}

/** Pending invites. Only owners and admins get rows back (RLS). */
export async function listPendingInvites(workspaceId: string): Promise<PendingInvite[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspace_invites")
    .select("id, email, role, expires_at")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });
  if (error) throw error;

  const now = Date.now();
  return data.map((row) => ({
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expires_at,
    expired: new Date(row.expires_at).getTime() <= now,
  }));
}
