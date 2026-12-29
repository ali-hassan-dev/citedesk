import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { widgetKey } from "./keys";

// Who a visitor is, for the limits only: their internet address, scrambled.
// The database never sees the address itself, and deletes the scrambled one
// after two days.

/** The first 64 bits. One person can have billions of IPv6 addresses, all with the same first half. */
function firstHalf(address: string): string {
  const [start = "", end] = address.split("%")[0]!.toLowerCase().split("::");
  const groups = (part: string) => (part ? part.split(":") : []);
  const head = groups(start);
  const tail = end === undefined ? [] : groups(end);
  // An IPv4 address at the end takes the place of two groups.
  const length = [...head, ...tail].reduce((sum, group) => sum + (group.includes(".") ? 2 : 1), 0);
  const all = [...head, ...Array<string>(end === undefined ? 0 : 8 - length).fill("0"), ...tail];
  return all
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(":");
}

/** The part of an address that stands for one visitor. */
export function countedPart(address: string): string {
  // The same IPv4 address, written the IPv6 way.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return mapped;
  if (isIP(address) === 6) return `${firstHalf(address)}::/64`;
  return isIP(address) === 4 ? address : "unknown";
}

/**
 * Vercel sets both headers itself and throws away what a visitor sends in
 * them. Without an address (not on Vercel), all visitors share one limit.
 */
function addressOf(request: Request): string {
  return (request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0] ?? "").trim();
}

/**
 * The visitor's address, scrambled with a secret and today's date. A plain
 * hash wouldn't do: there are only four billion IPv4 addresses, so trying
 * them all takes minutes. With the date in it, nobody can be followed from
 * one day to the next either.
 */
export function visitorOf(request: Request, now = new Date()): string {
  const today = now.toISOString().slice(0, 10);
  return createHmac("sha256", widgetKey("visitor")).update(`${today}|${countedPart(addressOf(request))}`).digest("hex");
}
