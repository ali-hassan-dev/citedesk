import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

// Next.js runs this before every matching request (it was called
// "middleware" before Next.js 16).
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Every path except:
  //   - static files and images
  //   - the home page, which is the same for everybody
  //   - the widget: its script, its chat window and its addresses. Shops'
  //     visitors have no login, and nobody's login may change what they see.
  //     Only these exact paths: /app/<name>/widget is a dashboard page.
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|widget\\.js$|widget$|api/widget/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).+)",
  ],
};
