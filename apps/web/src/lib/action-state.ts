// What every form action returns, so the form can show the result.
// Safe to import from browser components: no server code in here.

export type ActionState = {
  status: "idle" | "success" | "error";
  message: string;
  /** Set after creating an invite: the link, shown once so it can be copied. */
  inviteLink?: string;
};

export const IDLE: ActionState = { status: "idle", message: "" };

export function success(message: string, extra: Partial<ActionState> = {}): ActionState {
  return { status: "success", message, ...extra };
}

export function failure(message: string): ActionState {
  return { status: "error", message };
}
