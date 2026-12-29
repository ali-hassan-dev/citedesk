import { loadWidget } from "@/lib/widget/database";
import { KEY_PATTERN } from "@/lib/widget/requests";

// The bubble's name and colour. Every page view of every shop asks for them,
// so Vercel's network keeps the answer for five minutes and our code doesn't
// run again. The answer is the same for every website, or it couldn't be
// kept. Whether a website may use the chat is checked when somebody opens it.

const HEADERS = {
  "access-control-allow-origin": "*",
  "cache-control": "public, max-age=300, s-maxage=300",
};

export async function GET(_request: Request, { params }: RouteContext<"/api/widget/look/[key]">): Promise<Response> {
  const { key } = await params;
  if (!KEY_PATTERN.test(key)) return Response.json({ on: false }, { status: 404, headers: HEADERS });
  try {
    const widget = await loadWidget(key, null, 0);
    return Response.json(widget ? { on: true, name: widget.name, color: widget.color } : { on: false }, { headers: HEADERS });
  } catch (error) {
    console.error("[widget] Could not load the look of a widget.", error);
    return Response.json({ on: false }, { status: 500, headers: { ...HEADERS, "cache-control": "no-store" } });
  }
}
