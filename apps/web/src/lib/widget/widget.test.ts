import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { colorWarning, contrast, readableOn } from "./color";
import { makePass, readPass } from "./pass";
import { shopAddress } from "./shop";
import { countedPart, visitorOf } from "./visitor";

const KEY = "wk_0123456789abcdef0123456789abcdef";
const SHOP = "https://www.shop.test";

beforeEach(() => vi.stubEnv("CHAT_SIGNING_SECRET", "whsec_Y2l0ZWRlc2sgdW5pdCB0ZXN0Li4uLi4uLi4uLi4uLi4="));
afterEach(() => vi.unstubAllEnvs());

describe("the pass", () => {
  const now = Date.UTC(2026, 11, 30, 12);

  it("says which widget and website it is for, for an hour", () => {
    const pass = makePass(KEY, SHOP, now);
    expect(readPass(pass, now)).toMatchObject({ key: KEY, site: SHOP });
    expect(readPass(pass, now + 59 * 60_000)).not.toBeNull();
    expect(readPass(pass, now + 60 * 60_000)).toBeNull();
  });

  it("can't be changed or made by anybody else", () => {
    const [body, signature] = makePass(KEY, SHOP, now).split(".") as [string, string];
    const other = Buffer.from(JSON.stringify({ key: KEY, site: "https://evil.test", until: 9e9 })).toString("base64url");
    for (const bad of [`${other}.${signature}`, `${body}.`, body, `${body}.${signature}x`, `${body}.${signature}.x`, "", "a.b", null]) {
      expect(readPass(bad, now)).toBeNull();
    }
    vi.stubEnv("CHAT_SIGNING_SECRET", "whsec_YW5vdGhlciBzZWNyZXQuLi4uLi4uLi4uLi4uLi4uLg==");
    expect(readPass(`${body}.${signature}`, now)).toBeNull();
  });
});

describe("a visitor", () => {
  const from = (headers: Record<string, string>) => new Request("https://citedesk.test/", { headers });

  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002::1", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["2001:db8:0:0:1::", "2001:db8:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["64:ff9b::192.0.2.33", "64:ff9b:0:0::/64"],
    ["", "unknown"],
    ["not an address", "unknown"],
  ])("with the address %s is counted as %s", (address, counted) => {
    expect(countedPart(address)).toBe(counted);
  });

  it("is the same all day, somebody else tomorrow, and never recognisable", () => {
    const noon = new Date("2026-12-30T12:00:00Z");
    const visitor = visitorOf(from({ "x-real-ip": "203.0.113.7" }), noon);
    expect(visitor).toMatch(/^[0-9a-f]{64}$/);
    expect(visitorOf(from({ "x-real-ip": "203.0.113.7" }), new Date("2026-12-30T23:59:59Z"))).toBe(visitor);
    expect(visitorOf(from({ "x-real-ip": "203.0.113.7" }), new Date("2026-12-31T00:00:00Z"))).not.toBe(visitor);
    expect(visitorOf(from({ "x-real-ip": "203.0.113.8" }), noon)).not.toBe(visitor);
    vi.stubEnv("CHAT_SIGNING_SECRET", "whsec_YW5vdGhlciBzZWNyZXQuLi4uLi4uLi4uLi4uLi4uLg==");
    expect(visitorOf(from({ "x-real-ip": "203.0.113.7" }), noon)).not.toBe(visitor);
  });

  it("is found in either of the two headers Vercel sets", () => {
    const noon = new Date("2026-12-30T12:00:00Z");
    const visitor = visitorOf(from({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" }), noon);
    expect(visitorOf(from({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }), noon)).toBe(visitor);
  });
});

describe("the shop's address", () => {
  it("is read from the part after #", () => {
    expect(shopAddress(`#${encodeURIComponent(SHOP)}`)).toBe(SHOP);
    expect(shopAddress("#http%3A%2F%2Flocalhost%3A4000")).toBe("http://localhost:4000");
  });

  it.each(["", "#", "#null", "#*", "#https://www.shop.test/", "#https://www.shop.test/page", "#javascript:alert(1)", "#data:text/html,x", "#%"])(
    "is not %s",
    (hash) => {
      expect(shopAddress(hash)).toBeNull();
    },
  );
});

describe("the colour", () => {
  it("measures contrast like WCAG", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  it("always leaves text that can be read", () => {
    for (let red = 0; red < 256; red += 17) {
      for (let green = 0; green < 256; green += 17) {
        for (let blue = 0; blue < 256; blue += 17) {
          const color = `#${[red, green, blue].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
          expect(contrast(color, readableOn(color))).toBeGreaterThan(4.5);
        }
      }
    }
  });

  it("warns about a bubble that disappears on a white page", () => {
    expect(colorWarning("#18181b")).toBeNull();
    expect(colorWarning("#0f766e")).toBeNull();
    expect(colorWarning("#fde047")).toMatch(/hard to see/);
    expect(colorWarning("not a colour")).toBeNull();
  });
});
