import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

// Next.js runs this before every matching request (it was called
// "middleware" before Next.js 16).
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Every path except static files and images.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
