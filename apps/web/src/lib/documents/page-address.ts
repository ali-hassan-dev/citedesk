// Turns what someone typed into the address of a web page to import.
// Safe to import from browser components.
//
// This only checks the shape, so obvious mistakes get an answer at once.
// Which computer an address leads to is checked by the ingest service, right
// before it connects: it refuses private networks and unusual ports, on every
// redirect too. Nothing on this side could check that reliably.

export const MAX_PAGE_ADDRESS_CHARACTERS = 2000;

type PageAddress = { ok: true; url: string } | { ok: false; message: string };

const refuse = (message: string): PageAddress => ({ ok: false, message });

export function readPageAddress(typed: string): PageAddress {
  const text = typed.trim();
  if (!text) return refuse("Enter the address of a web page.");

  // "example.com/help" is fine: we add https://. A colon followed by a digit
  // is a port ("example.com:443"), anything else before a colon is a scheme.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text);
  const url = URL.parse(hasScheme ? text : `https://${text}`);
  if (hasScheme && !/^https?:\/\//i.test(text)) return refuse("Only web pages can be imported: http:// or https://.");
  if (!url || !/[.:]/.test(url.hostname)) {
    return refuse("That doesn't look like a web address. Try something like https://example.com/help.");
  }
  if (url.username || url.password) return refuse("Leave the user name and password out of the address.");

  // "#returns" only tells the browser where to scroll. Without it, two links
  // to one page count as the same page.
  url.hash = "";
  if (url.href.length > MAX_PAGE_ADDRESS_CHARACTERS) {
    return refuse("That address is too long. The limit is 2,000 characters.");
  }
  return { ok: true, url: url.href };
}
