import { toChatMessage } from "@/lib/chat/conversations";
import { refusal } from "@/lib/chat/respond";
import { isFriendlyDatabaseError } from "@/lib/server-actions";
import { loadVisitorChat } from "@/lib/widget/database";
import { passOf } from "@/lib/widget/pass";
import { visitorChatSchema } from "@/lib/widget/requests";

// A visitor's own chat. The chat window asks for it when somebody went to
// another page of the shop while an answer was being written.

export async function POST(request: Request): Promise<Response> {
  const pass = passOf(request);
  if (!pass) return refusal("Your chat has to reconnect. Please try again.", 401);
  const parsed = visitorChatSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refusal("Unknown chat.", 400);

  const { data, error } = await loadVisitorChat(pass, parsed.data);
  if (isFriendlyDatabaseError(error)) return refusal(error.message, 404);
  if (error) {
    console.error("[widget] Could not load a chat.", error);
    return refusal("Something went wrong on our side. Please try again.", 500);
  }
  return Response.json(
    { messages: data.map(toChatMessage), writing: data.at(-1)?.status === "pending" },
    { headers: { "cache-control": "no-store" } },
  );
}
