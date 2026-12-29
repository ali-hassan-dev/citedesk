import { chooseModels, neuronsToReserve } from "@/lib/chat/models";
import { refusal } from "@/lib/chat/respond";
import { serverEnv } from "@/lib/env.server";
import { loadWidget } from "@/lib/widget/database";
import { makePass } from "@/lib/widget/pass";
import { passRequestSchema } from "@/lib/widget/requests";
import { type WidgetSession, nextDay } from "@/lib/widget/session";

// A shop's page asks for a pass when somebody opens the chat. The browser
// itself writes the page's address into the Origin header, and a page can't
// change it. That is how we know which website this is.
//
// It stops other websites from using a shop's chat in their visitors'
// browsers. It doesn't stop a program, which can send any Origin it likes.
// The limits per visitor and per day are for that.

export async function POST(request: Request): Promise<Response> {
  const site = request.headers.get("origin");
  // "null" is what a sandboxed frame or a file on somebody's disk sends.
  if (!site || site === "null") return refusal("This chat only works on a website.", 403);
  // The page may read our reply, also when it is a refusal, so the script can say why.
  const headers = { "access-control-allow-origin": site, vary: "origin", "cache-control": "no-store" };

  const parsed = passRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refusal("This chat doesn't exist.", 404, headers);
  const { key } = parsed.data;

  try {
    // Is there room for one more question today?
    const model = chooseModels(serverEnv().CHAT_MODEL)[0]!;
    const widget = await loadWidget(key, site, neuronsToReserve(model));
    if (!widget) return refusal("This chat is switched off.", 404, headers);
    if (!widget.siteAllowed) return refusal("This chat isn't set up for this website.", 403, headers);
    const session: WidgetSession = {
      key,
      pass: makePass(key, site),
      name: widget.name,
      greeting: widget.greeting,
      color: widget.color,
      starters: widget.starters,
      closedUntil: widget.hasRoom ? null : nextDay(),
    };
    return Response.json(session, { headers });
  } catch (error) {
    console.error("[widget] Could not make a pass.", error);
    return refusal("Something went wrong on our side. Please try again.", 500, headers);
  }
}
