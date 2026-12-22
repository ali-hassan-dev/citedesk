import { describe, expect, it } from "vitest";
import { emailSchema, firstError, importPageSchema, inviteSchema, workspaceNameSchema } from "./validation";

const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-0000000000aa";

describe("emailSchema", () => {
  it("trims and lowercases the address", () => {
    expect(emailSchema.parse("  Ava@Example.COM ")).toBe("ava@example.com");
  });

  it("rejects things that are not email addresses", () => {
    const result = emailSchema.safeParse("not-an-email");
    expect(result.success).toBe(false);
    if (!result.success) expect(firstError(result.error)).toBe("Enter a valid email address.");
  });
});

describe("workspaceNameSchema", () => {
  it("trims the name", () => {
    expect(workspaceNameSchema.parse("  Northwind Outdoor  ")).toBe("Northwind Outdoor");
  });

  it("rejects blank and very long names", () => {
    expect(workspaceNameSchema.safeParse("   ").success).toBe(false);
    expect(workspaceNameSchema.safeParse("x".repeat(81)).success).toBe(false);
  });
});

describe("importPageSchema", () => {
  it("returns the cleaned address", () => {
    const parsed = importPageSchema.parse({ workspaceId: WORKSPACE_ID, url: " example.com/help#returns " });
    expect(parsed.url).toBe("https://example.com/help");
  });

  it("explains what is wrong with an address", () => {
    for (const [url, reason] of [
      ["", "Enter the address of a web page."],
      [null, "Enter the address of a web page."],
      ["file:///etc/passwd", "Only web pages can be imported: http:// or https://."],
    ] as const) {
      const result = importPageSchema.safeParse({ workspaceId: WORKSPACE_ID, url });
      expect(result.success).toBe(false);
      if (!result.success) expect(firstError(result.error)).toBe(reason);
    }
  });
});

describe("inviteSchema", () => {
  it("accepts admin and agent invites", () => {
    for (const role of ["admin", "agent"]) {
      expect(
        inviteSchema.safeParse({ workspaceId: WORKSPACE_ID, email: "a@b.co", role }).success,
      ).toBe(true);
    }
  });

  it("never accepts an owner invite", () => {
    const result = inviteSchema.safeParse({
      workspaceId: WORKSPACE_ID,
      email: "a@b.co",
      role: "owner",
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(firstError(result.error)).toBe("Pick a role: admin or agent.");
  });

  it("rejects an unknown workspace id", () => {
    const result = inviteSchema.safeParse({ workspaceId: "nope", email: "a@b.co", role: "agent" });
    expect(result.success).toBe(false);
  });
});
