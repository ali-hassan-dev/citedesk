import "server-only";
import { type ActionState, failure } from "@/lib/action-state";
import { AccessDeniedError } from "@/lib/auth/require-membership";

/**
 * Turns an error into a safe message for the form. Known refusals keep their
 * text. Anything else is logged on the server and shown as a generic message,
 * so internal details never reach the browser.
 */
export function failureFrom(error: unknown, context: string): ActionState {
  if (error instanceof AccessDeniedError) {
    return failure(error.message);
  }
  console.error(`[${context}]`, error);
  return failure("Something went wrong on our side. Please try again.");
}

/**
 * Our own database functions raise errors with code P0001 and a message
 * written for people (for example "This invite has expired"), so those can
 * be shown as they are.
 */
export function isFriendlyDatabaseError(
  error: { code?: string; message: string } | null,
): error is { code: string; message: string } {
  return error?.code === "P0001";
}
