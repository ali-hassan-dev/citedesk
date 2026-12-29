import { loadWidget } from "@/lib/widget/database";
import { KEY_PATTERN } from "@/lib/widget/requests";

// The bubble's name and colour. Every page view of every shop asks for them,
// so Vercel's network keeps the answer for five minutes and our code doesn't
// run again. The answer is the same for every website, or it couldn't be
// kept. Whether a website may use the chat is checked when somebody opens it.

const headersFor = (seconds: number) => ({
  "access-control-allow-origin": "*",
  "cache-control": `public, max-age=${seconds}, s-maxage=${seconds}`,
});
const ON = headersFor(300);
/** Shorter, so an owner who just switched the widget on sees it soon. */
const OFF = headersFor(60);

export async function GET(_request: Request, { params }: RouteContext<"/api/widget/look/[key]">): Promise<Response> {
  const { key } = await params;
  if (!KEY_PATTERN.test(key)) return Response.json({ on: false }, { status: 404, headers: OFF });
  try {
    const widget = await loadWidget(key, null, 0);
    if (!widget) return Response.json({ on: false }, { headers: OFF });
    return Response.json({ on: true, name: widget.name, color: widget.color }, { headers: ON });
  } catch (error) {
    console.error("[widget] Could not load the look of a widget.", error);
    return Response.json({ on: false }, { status: 500, headers: { ...OFF, "cache-control": "no-store" } });
  }
}
