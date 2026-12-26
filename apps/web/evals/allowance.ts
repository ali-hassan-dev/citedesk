import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type ChatModel, neuronsToReserve } from "@/lib/chat/models";

// The answer test shares Cloudflare's 10,000 free neurons a day with the live
// chat, which stops at 8,000. This keeps the test inside the rest, counted
// per day in UTC in a small file next to this one.

const FILE = path.join(import.meta.dirname, ".neurons-used.json");
export const DAILY_NEURONS = Number(process.env.EVAL_DAILY_NEURONS || 1900);

type Used = Record<string, number>;
const today = () => new Date().toISOString().slice(0, 10);
const read = (): Used => (existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Used) : {});

let reserved = 0;

export const usedToday = () => read()[today()] ?? 0;

/** Reserves room for one question, as much as the app does. False when today's share is used up. */
export function reserve(model: ChatModel): boolean {
  const needed = neuronsToReserve(model);
  if (usedToday() + reserved + needed > DAILY_NEURONS) return false;
  reserved += needed;
  return true;
}

/** Books what the question really used. */
export function book(model: ChatModel, neurons: number): void {
  reserved -= neuronsToReserve(model);
  const used = read();
  writeFileSync(FILE, JSON.stringify({ [today()]: (used[today()] ?? 0) + neurons }));
}
