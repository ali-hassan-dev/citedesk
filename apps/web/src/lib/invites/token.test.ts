import { describe, expect, it } from "vitest";
import { createInviteToken, hashInviteToken, looksLikeInviteToken } from "./token";

describe("invite tokens", () => {
  it("hashes exactly like Postgres encode(sha256(...), 'hex')", () => {
    // Known SHA-256 test vector for "abc".
    expect(hashInviteToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("makes URL-safe 43 character tokens and stores only their hash", () => {
    const { token, tokenHash } = createInviteToken();
    expect(looksLikeInviteToken(token)).toBe(true);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(hashInviteToken(token));
    expect(tokenHash).not.toContain(token);
  });

  it("never makes the same token twice", () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => createInviteToken().token));
    expect(tokens.size).toBe(1000);
  });

  it("rejects values that are not invite tokens", () => {
    expect(looksLikeInviteToken("short")).toBe(false);
    expect(looksLikeInviteToken(`${"a".repeat(42)}/`)).toBe(false);
    expect(looksLikeInviteToken("a".repeat(44))).toBe(false);
  });
});
