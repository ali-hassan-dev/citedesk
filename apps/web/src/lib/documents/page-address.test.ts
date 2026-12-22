import { describe, expect, it } from "vitest";
import { readPageAddress } from "./page-address";

describe("readPageAddress", () => {
  it.each([
    ["https://example.com/help", "https://example.com/help"],
    ["  http://example.com/help  ", "http://example.com/help"],
    ["example.com/help", "https://example.com/help"],
    ["example.com:443/help", "https://example.com/help"],
    ["HTTPS://Example.COM", "https://example.com/"],
    ["https://example.com/help?lang=en#returns", "https://example.com/help?lang=en"],
    ["https://example.com/@team/post", "https://example.com/@team/post"],
    ["https://example.com/a b", "https://example.com/a%20b"],
    ["https://b\u00fccher.example/h\u00fclfe", "https://xn--bcher-kva.example/h%C3%BClfe"],
  ])("reads %s", (typed, url) => {
    expect(readPageAddress(typed)).toEqual({ ok: true, url });
  });

  it.each([
    ["", "Enter the address"],
    ["   ", "Enter the address"],
    ["returns policy", "doesn't look like a web address"],
    ["localhost", "doesn't look like a web address"],
    ["https://", "doesn't look like a web address"],
    ["javascript:alert(1)", "Only web pages"],
    ["file:///etc/passwd", "Only web pages"],
    ["ftp://example.com/a", "Only web pages"],
    ["mailto:help@example.com", "Only web pages"],
    ["https://ava:secret@example.com/", "user name and password"],
    [`https://example.com/${"a".repeat(1981)}`, "too long"],
  ])("refuses %s", (typed, reason) => {
    const result = readPageAddress(typed);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(reason);
  });
});
