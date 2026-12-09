// After sign in we send people back to the page they wanted ("next").
// That value comes from the URL, so an attacker could set it to their own
// site and use our login page to bounce people there. This only allows
// paths on our own site.

const BASE = "http://citedesk.internal";

export function safeNextPath(value: unknown, fallback = "/app"): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    return fallback;
  }

  // Must be a path like "/app". "//evil.com" and "/\evil.com" are treated by
  // browsers as links to another site.
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return fallback;
  }

  // Control characters (tabs, new lines) can also confuse browsers.
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    return fallback;
  }

  try {
    const url = new URL(value, BASE);
    if (url.origin !== BASE) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
