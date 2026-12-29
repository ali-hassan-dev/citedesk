import { refusal } from "@/lib/chat/respond";
import { isFriendlyDatabaseError } from "@/lib/server-actions";
import { loadVisitorSource } from "@/lib/widget/database";
import { passOf } from "@/lib/widget/pass";
import { visitorSourceSchema } from "@/lib/widget/requests";

// The text behind a source, when a visitor clicks it. The database only
// gives it when an answer in the visitor's own chat names that section.

export async function POST(request: Request): Promise<Response> {
  const pass = passOf(request);
  if (!pass) return refusal("Your chat has to reconnect. Please try again.", 401);
  const parsed = visitorSourceSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refusal("Unknown source.", 400);

  const { data, error } = await loadVisitorSource(pass, parsed.data.chat, parsed.data.sectionId);
  if (isFriendlyDatabaseError(error)) return refusal(error.message, 404);
  if (error) {
    console.error("[widget] Could not load a source.", error);
    return refusal("The source could not be loaded. Please try again.", 500);
  }
  return Response.json(data ? { status: "found", content: data.content } : { status: "gone" }, {
    headers: { "cache-control": "no-store" },
  });
}
