// Builds the invite email. Kept free of side effects so it can be unit tested.
//
// The workspace name and the inviter's name are typed by users, so they are
// escaped before going into the HTML version. Otherwise someone could name a
// workspace "<a href=...>" and put their own link in our email.

export type InviteEmailInput = {
  workspaceName: string;
  inviterName: string;
  role: string;
  link: string;
};

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildInviteEmail({ workspaceName, inviterName, role, link }: InviteEmailInput) {
  const subject = `${inviterName} invited you to ${workspaceName} on CiteDesk`;

  const text = [
    `${inviterName} invited you to join ${workspaceName} on CiteDesk as ${role === "admin" ? "an admin" : "an agent"}.`,
    "",
    "Accept the invite:",
    link,
    "",
    "The link works once and expires in 7 days. Sign in with this email address to accept it.",
    "If you weren't expecting this, you can ignore this email.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="en">
  <body style="font-family: system-ui, sans-serif; color: #18181b; line-height: 1.5">
    <p><strong>${escapeHtml(inviterName)}</strong> invited you to join <strong>${escapeHtml(workspaceName)}</strong> on CiteDesk as ${role === "admin" ? "an admin" : "an agent"}.</p>
    <p><a href="${escapeHtml(link)}" style="display: inline-block; background: #18181b; color: #ffffff; padding: 10px 16px; border-radius: 6px; text-decoration: none">Accept the invite</a></p>
    <p style="color: #52525b; font-size: 14px">The link works once and expires in 7 days. Sign in with this email address to accept it. If you weren't expecting this, you can ignore this email.</p>
  </body>
</html>`;

  return { subject, text, html };
}
