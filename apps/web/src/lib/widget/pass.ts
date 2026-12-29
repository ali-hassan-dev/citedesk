import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { widgetKey } from "./keys";

// The pass: "this key, on this website, until then", signed by us. A shop's
// page gets one when somebody opens the chat, and every question carries it.
//
// It can't be what proves that a chat is yours: everybody who opens the chat
// on that website gets one. A chat has its own secret for that.

const PASS_SECONDS = 60 * 60;

const passSchema = z.object({ key: z.string(), site: z.string(), until: z.number() });
export type Pass = z.infer<typeof passSchema>;

const sign = (body: string) => createHmac("sha256", widgetKey("pass")).update(body).digest();

export function makePass(key: string, site: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ key, site, until: Math.floor(now / 1000) + PASS_SECONDS })).toString("base64url");
  return `${body}.${sign(body).toString("base64url")}`;
}

/** What a pass says, or null when we didn't make it or it is over. */
export function readPass(text: string | null, now = Date.now()): Pass | null {
  const [body, signature, ...rest] = (text ?? "").split(".");
  if (!body || !signature || rest.length > 0) return null;
  const given = Buffer.from(signature, "base64url");
  const expected = sign(body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const pass = passSchema.safeParse(JSON.parse(Buffer.from(body, "base64url").toString()));
  return pass.success && pass.data.until > now / 1000 ? pass.data : null;
}

/** The pass that came with a request: "Authorization: Bearer ...". */
export function passOf(request: Request): Pass | null {
  return readPass(/^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? null);
}
