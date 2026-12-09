import { z } from "zod";
import { INVITABLE_ROLES, WORKSPACE_ROLES } from "@/lib/auth/permissions";

// Everything a form sends is checked here before it reaches the database.
// The database has its own checks too; these give friendly messages first.

export const emailSchema = z
  .string({ error: "Enter your email address." })
  .trim()
  .toLowerCase()
  .max(254, { error: "That email address is too long." })
  .pipe(z.email({ error: "Enter a valid email address." }));

export const workspaceNameSchema = z
  .string({ error: "Enter a workspace name." })
  .trim()
  .min(1, { error: "Enter a workspace name." })
  .max(80, { error: "Use 80 characters or fewer." });

export const workspaceIdSchema = z.uuid({ error: "Unknown workspace." });

export const inviteSchema = z.object({
  workspaceId: workspaceIdSchema,
  email: emailSchema,
  role: z.enum(INVITABLE_ROLES, { error: "Pick a role: admin or agent." }),
});

export const changeRoleSchema = z.object({
  workspaceId: workspaceIdSchema,
  userId: z.uuid({ error: "Unknown member." }),
  role: z.enum(WORKSPACE_ROLES, { error: "Pick a valid role." }),
});

export const removeMemberSchema = z.object({
  workspaceId: workspaceIdSchema,
  userId: z.uuid({ error: "Unknown member." }),
});

export const revokeInviteSchema = z.object({
  workspaceId: workspaceIdSchema,
  inviteId: z.uuid({ error: "Unknown invite." }),
});

/** The first error message, ready to show next to a form. */
export function firstError(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Something in the form is not valid.";
}
