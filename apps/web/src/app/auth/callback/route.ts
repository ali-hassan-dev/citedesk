import { type NextRequest, NextResponse } from "next/server";
import { siteUrl } from "@/lib/env";
import { safeNextPath } from "@/lib/safe-redirect";
import { createClient } from "@/lib/supabase/server";

/**
 * Magic links and GitHub both come back here with a one-time "code".
 * We swap the code for a login session (stored in cookies), then continue to
 * the page the person wanted. The swap only works in the browser that asked
 * for the link, which stops a stolen link from being used elsewhere.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const next = safeNextPath(searchParams.get("next"));

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(siteUrl(next));
    }
    console.error("[auth/callback]", error.message);
  }

  const login = new URL(siteUrl("/login"));
  login.searchParams.set("error", "link");
  login.searchParams.set("next", next);
  return NextResponse.redirect(login);
}
