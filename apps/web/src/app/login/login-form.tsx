"use client";

import { useActionState } from "react";
import { FormMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { inputClass, labelClass } from "@/components/ui";
import { IDLE } from "@/lib/action-state";
import { sendMagicLink, signInWithGitHub } from "./actions";

export function LoginForm({
  next,
  linkError,
  githubEnabled,
}: {
  next: string;
  linkError?: string;
  githubEnabled: boolean;
}) {
  const [state, formAction] = useActionState(sendMagicLink, IDLE);

  if (state.status === "success") {
    return (
      <div role="status" className="space-y-2 rounded-md bg-emerald-50 p-4 text-sm text-emerald-900">
        <p className="font-medium">Check your email</p>
        <p>{state.message}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {linkError && state.status === "idle" ? (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">
          {linkError}
        </p>
      ) : null}

      <form action={formAction} className="space-y-3">
        <input type="hidden" name="next" value={next} />
        <div className="space-y-1">
          <label htmlFor="email" className={labelClass}>
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            className={inputClass}
            placeholder="you@company.com"
          />
        </div>
        <SubmitButton pendingText="Sending..." className="w-full">
          Email me a sign-in link
        </SubmitButton>
        <FormMessage state={state} />
      </form>

      {githubEnabled ? (
        <form action={signInWithGitHub}>
          <input type="hidden" name="next" value={next} />
          <SubmitButton variant="secondary" pendingText="Opening GitHub..." className="w-full">
            Continue with GitHub
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}
