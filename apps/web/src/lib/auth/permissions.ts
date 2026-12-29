// Who may do what inside a workspace.
//
// These rules mirror the RLS policies in supabase/migrations. The database
// enforces them no matter what; the app uses this copy to check before every
// write (so a refused action gets a clear message) and to hide buttons a
// person can't use. Change both places together.

export const WORKSPACE_ROLES = ["owner", "admin", "agent"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

/** Roles that may manage members and invites. */
export const MANAGER_ROLES = ["owner", "admin"] as const satisfies readonly WorkspaceRole[];

/** Roles an invite can grant. Owners are made by promotion, never by invite. */
export const INVITABLE_ROLES = ["admin", "agent"] as const satisfies readonly WorkspaceRole[];
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export const ROLE_LABELS: Record<WorkspaceRole, string> = {
  owner: "Owner",
  admin: "Admin",
  agent: "Agent",
};

export function hasRole(role: WorkspaceRole, allowed: readonly WorkspaceRole[]): boolean {
  return allowed.includes(role);
}

export function canRenameWorkspace(actor: WorkspaceRole): boolean {
  return hasRole(actor, MANAGER_ROLES);
}

export function canDeleteWorkspace(actor: WorkspaceRole): boolean {
  return actor === "owner";
}

export function canInvite(actor: WorkspaceRole): boolean {
  return hasRole(actor, MANAGER_ROLES);
}

/**
 * Owners can change anyone's role. Admins can change the roles of non-owners,
 * and can't make anyone an owner. Agents can't change roles.
 */
export function canChangeRole(
  actor: WorkspaceRole,
  target: WorkspaceRole,
  next: WorkspaceRole,
): boolean {
  if (actor === "owner") return true;
  if (actor === "admin") return target !== "owner" && next !== "owner";
  return false;
}

/** Roles the actor may pick for a member who currently has `target`. */
export function assignableRoles(actor: WorkspaceRole, target: WorkspaceRole): WorkspaceRole[] {
  return WORKSPACE_ROLES.filter((next) => canChangeRole(actor, target, next));
}

/**
 * Anyone can leave. Owners can remove anyone. Admins can remove non-owners.
 * The database also blocks removing the last owner.
 */
export function canRemoveMember(
  actor: WorkspaceRole,
  target: WorkspaceRole,
  isSelf: boolean,
): boolean {
  if (isSelf) return true;
  if (actor === "owner") return true;
  if (actor === "admin") return target !== "owner";
  return false;
}

/** Owners and admins set up the chat on the business's website. */
export function canManageWidget(actor: WorkspaceRole): boolean {
  return hasRole(actor, MANAGER_ROLES);
}

/** Owners and admins add, retry and delete documents. Agents can only see them. */
export function canManageDocuments(actor: WorkspaceRole): boolean {
  return hasRole(actor, MANAGER_ROLES);
}
