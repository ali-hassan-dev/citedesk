import { z } from "zod";
import { INVITABLE_ROLES, WORKSPACE_ROLES } from "@/lib/auth/permissions";
import { MAX_FILE_BYTES } from "@/lib/documents/files";
import { readPageAddress } from "@/lib/documents/page-address";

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

export const startUploadSchema = z.object({
  workspaceId: workspaceIdSchema,
  name: z
    .string({ error: "The file needs a name." })
    .trim()
    .min(1, { error: "The file needs a name." })
    .max(255, { error: "File names can be at most 255 characters." }),
  size: z
    .number({ error: "Unknown file size." })
    .int()
    .positive({ error: "This file is empty." })
    .max(MAX_FILE_BYTES, { error: "Files can be at most 10 MB." }),
});

export const importPageSchema = z.object({
  workspaceId: workspaceIdSchema,
  url: z.string({ error: "Enter the address of a web page." }).transform((typed, context) => {
    const address = readPageAddress(typed);
    if (address.ok) return address.url;
    context.addIssue({ code: "custom", message: address.message });
    return z.NEVER;
  }),
});

export const documentActionSchema = z.object({
  workspaceId: workspaceIdSchema,
  documentId: z.uuid({ error: "Unknown document." }),
});

/** The same limit the database and the ingest service enforce. */
export const MAX_SEARCH_CHARACTERS = 500;

/** The same limit the database enforces in chat_begin. */
export const MAX_QUESTION_CHARACTERS = 500;

export const chatRequestSchema = z.object({
  workspaceId: workspaceIdSchema,
  /** Null starts a new chat. */
  conversationId: z.uuid({ error: "Unknown chat." }).nullable(),
  question: z
    .string({ error: "Type a question." })
    .trim()
    .min(1, { error: "Type a question." })
    .max(MAX_QUESTION_CHARACTERS, { error: `A question can be at most ${MAX_QUESTION_CHARACTERS} characters.` }),
});

export const deleteChatSchema = z.object({
  workspaceId: workspaceIdSchema,
  conversationId: z.uuid({ error: "Unknown chat." }),
});

export const readSourceSchema = z.object({
  workspaceId: workspaceIdSchema,
  documentId: z.uuid({ error: "Unknown document." }),
  sectionId: z.number().int().positive(),
});

export const searchSchema = z.object({
  workspaceId: workspaceIdSchema,
  query: z
    .string({ error: "Type a question to search for." })
    .trim()
    .min(1, { error: "Type a question to search for." })
    .max(MAX_SEARCH_CHARACTERS, { error: `A search can be at most ${MAX_SEARCH_CHARACTERS} characters.` }),
});
