import type { ActionState } from "@/lib/action-state";

/** Shows the result of a form action. Screen readers announce it. */
export function FormMessage({ state }: { state: ActionState }) {
  if (state.status === "idle" || !state.message) return null;

  const isError = state.status === "error";
  return (
    <p
      role={isError ? "alert" : "status"}
      className={`text-sm ${isError ? "text-red-700" : "text-emerald-700"}`}
    >
      {state.message}
    </p>
  );
}
