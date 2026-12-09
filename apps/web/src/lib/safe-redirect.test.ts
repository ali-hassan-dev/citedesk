import { describe, expect, it } from "vitest";
import { safeNextPath } from "./safe-redirect";

describe("safeNextPath", () => {
  it("keeps paths on our own site", () => {
    expect(safeNextPath("/app")).toBe("/app");
    expect(safeNextPath("/invite/abc?x=1#top")).toBe("/invite/abc?x=1#top");
  });

  it.each([
    ["another site", "https://evil.example"],
    ["a protocol-relative link", "//evil.example"],
    ["a backslash trick", "/\\evil.example"],
    ["a javascript link", "javascript:alert(1)"],
    ["a relative path", "app"],
    ["a hidden new line", "/app\n//evil.example"],
    ["an empty value", ""],
  ])("falls back for %s", (_label, value) => {
    expect(safeNextPath(value)).toBe("/app");
  });

  it("falls back when the value is missing or not a string", () => {
    expect(safeNextPath(undefined)).toBe("/app");
    expect(safeNextPath(null)).toBe("/app");
    expect(safeNextPath(["/app"])).toBe("/app");
  });

  it("uses the given fallback", () => {
    expect(safeNextPath("https://evil.example", "/login")).toBe("/login");
  });
});
