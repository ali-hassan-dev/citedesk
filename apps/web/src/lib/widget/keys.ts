import "server-only";
import { createHmac } from "node:crypto";
import { serverEnv } from "@/lib/env.server";

/**
 * A separate key for each use, all made from CHAT_SIGNING_SECRET. Knowing one
 * says nothing about the others, and there is no second secret to set up.
 */
export function widgetKey(use: "pass" | "visitor"): Buffer {
  const secret = serverEnv().CHAT_SIGNING_SECRET;
  if (!secret) throw new Error("CHAT_SIGNING_SECRET is not set. See docs/setup.md.");
  return createHmac("sha256", secret).update(`citedesk widget ${use} v1`).digest();
}
