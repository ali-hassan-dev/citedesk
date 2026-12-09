import { describe, expect, it } from "vitest";
import { buildInviteEmail, escapeHtml } from "./invite-email";

const base = {
  workspaceName: "Northwind Outdoor",
  inviterName: "Ava Reed",
  role: "agent",
  link: "https://citedesk.example/invite/abc",
};

describe("buildInviteEmail", () => {
  it("names the workspace, the inviter, the role and the link", () => {
    const email = buildInviteEmail(base);
    expect(email.subject).toBe("Ava Reed invited you to Northwind Outdoor on CiteDesk");
    expect(email.text).toContain("as an agent");
    expect(email.text).toContain(base.link);
    expect(email.html).toContain(`href="${base.link}"`);
  });

  it("escapes names typed by users so they can't inject HTML", () => {
    const email = buildInviteEmail({
      ...base,
      workspaceName: '<a href="https://evil.example">Click</a>',
      inviterName: "<script>alert(1)</script>",
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain('<a href="https://evil.example">');
    expect(email.html).toContain("&lt;script&gt;");
  });

  it("says 'an admin' for admin invites", () => {
    expect(buildInviteEmail({ ...base, role: "admin" }).text).toContain("as an admin");
  });
});

describe("escapeHtml", () => {
  it("escapes the five special characters", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });
});
