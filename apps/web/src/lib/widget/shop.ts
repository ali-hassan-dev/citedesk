import type { ToChat, ToShop } from "./session";

// The chat window's side of the talk with the shop's page. Messages between
// two websites can be sent by anybody, so both sides check exactly who sent
// one, and say exactly who may read theirs.

/**
 * The shop's address, from the part after "#" that public/widget.js adds.
 * Null for anything but a plain web address, "null" included: that is what
 * pages without an address call themselves, so it could be anybody.
 */
export function shopAddress(hash: string): string | null {
  try {
    const address = decodeURIComponent(hash.replace(/^#/, ""));
    const { origin, protocol } = new URL(address);
    return origin === address && (protocol === "https:" || protocol === "http:") ? origin : null;
  } catch {
    return null;
  }
}

/** The browser only delivers it when the page around us really has this address. */
export function tellShop(shop: string, message: ToShop): void {
  window.parent.postMessage(message, shop);
}

/** Calls back for messages from exactly the page around us, at exactly this address. Returns how to stop. */
export function listenToShop(shop: string, onMessage: (message: ToChat) => void): () => void {
  const listen = (event: MessageEvent<ToChat | null>) => {
    if (event.origin === shop && event.source === window.parent && event.data?.type) onMessage(event.data);
  };
  window.addEventListener("message", listen);
  return () => window.removeEventListener("message", listen);
}

const PASS_TIMEOUT_MS = 15_000;

/** Asks the shop's page for a new pass and waits for it. */
export function askShopForPass(shop: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      stopListening();
    };
    const stopListening = listenToShop(shop, (message) => {
      if (message.type === "citedesk:session") resolve(message.session.pass);
      else if (message.type === "citedesk:failed") reject(new Error(message.message));
      else return;
      done();
    });
    const timer = setTimeout(() => {
      reject(new Error("The chat could not reconnect. Please try again."));
      done();
    }, PASS_TIMEOUT_MS);
    tellShop(shop, { type: "citedesk:renew" });
  });
}
