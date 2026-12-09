"use server";

import { redirect } from "next/navigation";
import { type ActionState, failure, success } from "@/lib/action-state";
import { siteUrl } from "@/lib/env";
import { safeNextPath } from "@/lib/safe-redirect";
import { createClient } from "@/lib/supabase/server";
import { emailSchema, firstError } from "@/lib/validation";

/** Where Supabase sends people back after they click the link or approve GitHub. */
function callbackUrl(next: string): string {
  // Built from our configured site address, never from request headers, so a
  // forged Host header can't make us email links to someone else's site.
  const url = new URL(siteUrl("/auth/callback"));
  url.searchParams.set("next", next);
  return url.toString();
}

/**
 * Emails a one-time sign-in link. New email addresses get an account
 * automatically, and the reply is the same either way, so the form never
 * reveals who already has an account.
 */
export async function sendMagicLink(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = emailSchema.safeParse(formData.get("email"));
  if (!parsed.success) return failure(firstError(parsed.error));

  const next = safeNextPath(formData.get("next"));
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email: parsed.data,
    options: { emailRedirectTo: callbackUrl(next) },
  });

  if (error) {
    if (error.status === 429) {
      return failure("Too many sign-in emails. Wait a minute, then try again.");
    }
    console.error("[sendMagicLink]", error.message);
    return failure("We couldn't send the email. Please try again.");
  }

  return success(
    `We sent a sign-in link to ${parsed.data}. Open it in this browser. It works once and expires in an hour.`,
  );
}

/** Starts GitHub sign-in by sending the browser to GitHub. */
export async function signInWithGitHub(formData: FormData): Promise<void> {
  const next = safeNextPath(formData.get("next"));
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "github",
    options: { redirectTo: callbackUrl(next) },
  });

  if (error || !data.url) {
    console.error("[signInWithGitHub]", error?.message);
    redirect(`/login?error=github&next=${encodeURIComponent(next)}`);
  }
  redirect(data.url);
}
