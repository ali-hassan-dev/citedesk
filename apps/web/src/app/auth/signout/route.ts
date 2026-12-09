import { NextResponse } from "next/server";
import { siteUrl } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";

/** Ends the session and clears the login cookies. POST only, so a link can't sign you out. */
export async function POST() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  // 303 tells the browser to follow up with a normal GET of the login page.
  return NextResponse.redirect(siteUrl("/login"), { status: 303 });
}
