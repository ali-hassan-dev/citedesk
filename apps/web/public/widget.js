// CiteDesk's chat bubble. A shop adds one line to its pages:
//
//   <script src="https://citedesk-ai.vercel.app/widget.js" data-key="wk_..." async></script>
//
// This file is served as it is, with no build step, so what you read here is
// what runs on the shop's page. It draws the bubble and nothing else until
// somebody clicks it. The chat itself is a page of ours in a frame, so the
// shop's page can't read it and it can't read the shop's page. The two only
// send each other the messages listed in src/lib/widget/session.ts.
(() => {
  "use strict";

  // currentScript is empty when a "speed" plugin has moved the script around.
  const script = document.currentScript ?? document.querySelector('script[data-key^="wk_"][src*="/widget.js"]');
  const key = script?.dataset.key ?? "";
  if (!/^wk_[0-9a-f]{32}$/.test(key)) {
    console.warn("CiteDesk: the script needs data-key, as shown on your Widget page.");
    return;
  }
  // Added twice, for example by a theme and a plugin: one bubble is enough.
  // And none on a page without an address, such as a file or a sandboxed frame.
  if (window.citedeskWidget || location.origin === "null") return;
  window.citedeskWidget = true;

  const HOME = new URL(script.src).origin;
  const STORAGE_KEY = "citedesk-open";
  const PHONE = "(max-width: 480px)";

  // The browser can block storage. Then the chat doesn't open by itself on
  // the next page, and everything else still works.
  const remember = (open) => {
    try {
      if (open) sessionStorage.setItem(STORAGE_KEY, key);
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch {}
  };
  const wasOpen = () => {
    try {
      return sessionStorage.getItem(STORAGE_KEY) === key;
    } catch {
      return false;
    }
  };

  /** White or black, whichever is easier to read on the colour. The same sum as in src/lib/widget/color.ts. */
  function readableOn(color) {
    const [red, green, blue] = [1, 3, 5].map((start) => {
      const value = Number.parseInt(color.slice(start, start + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    const light = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    return 1.05 / (light + 0.05) >= (light + 0.05) / 0.05 ? "#ffffff" : "#000000";
  }

  const CSS = `
    * { box-sizing: border-box; }
    button {
      all: unset; box-sizing: border-box; cursor: pointer;
      position: fixed; right: 20px; bottom: 20px; width: 56px; height: 56px; border-radius: 50%;
      display: grid; place-items: center; z-index: 2147483646;
      background: var(--color); color: var(--text); box-shadow: 0 4px 16px rgb(0 0 0 / 0.25);
    }
    button:focus-visible { outline: 3px solid var(--color); outline-offset: 3px; }
    svg { width: 26px; height: 26px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    iframe {
      position: fixed; right: 20px; bottom: 88px; width: 384px; height: min(640px, calc(100vh - 108px));
      border: 0; border-radius: 12px; background: #fff; box-shadow: 0 8px 32px rgb(0 0 0 / 0.28);
      color-scheme: light; z-index: 2147483647;
    }
    [hidden] { display: none; }
    @media ${PHONE} {
      iframe { inset: 0; width: 100%; height: 100vh; height: 100dvh; border-radius: 0; }
    }
    @media print { button, iframe { display: none; } }
  `;

  const ICONS = {
    chat: "M21 12a8 8 0 0 1-8 8H4l2-3.5A8 8 0 1 1 21 12Z M9 12h.01 M13 12h.01 M17 12h.01",
    close: "M6 6l12 12 M18 6L6 18",
  };

  function draw(look) {
    const host = document.createElement("citedesk-widget");
    const root = host.attachShadow({ mode: "open" });
    // Whatever the shop's styles say about "every element", start from nothing.
    host.style.setProperty("all", "initial", "important");
    host.style.setProperty("--color", look.color);
    host.style.setProperty("--text", readableOn(look.color));
    // A style sheet made here also works on websites that forbid <style>.
    if (root.adoptedStyleSheets) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } else {
      root.append(Object.assign(document.createElement("style"), { textContent: CSS }));
    }

    const button = document.createElement("button");
    button.type = "button";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    icon.append(path);
    button.append(icon);
    root.append(button);

    /** The chat window. It is only made, and loaded, the first time somebody opens the chat. */
    let frame = null;
    /** The last thing we have to tell it: a session, or why there is none. */
    let news = null;
    let ready = false;
    let focusWanted = false;
    let isOpen = false;

    const send = (message) => frame.contentWindow.postMessage(message, HOME);
    function deliver() {
      if (!ready) return;
      if (news) send(news);
      if (news && focusWanted) {
        focusWanted = false;
        frame.focus();
        send({ type: "citedesk:focus" });
      }
    }

    async function getPass() {
      news = null;
      try {
        const response = await fetch(`${HOME}/api/widget/pass`, {
          method: "POST",
          body: JSON.stringify({ key }),
          credentials: "omit",
        });
        if (response.ok) {
          news = { type: "citedesk:session", session: await response.json() };
        } else {
          news = { type: "citedesk:failed", message: await response.text() };
          if (response.status === 403) {
            console.warn(`CiteDesk: add ${location.origin} to the allowed websites on your Widget page.`);
          }
        }
      } catch {
        news = { type: "citedesk:failed", message: "The chat could not be reached. Please try again." };
      }
      deliver();
    }

    function show(open, byClick) {
      isOpen = open;
      remember(open);
      if (open && !frame) {
        frame = document.createElement("iframe");
        frame.title = `Chat with ${look.name}`;
        // The part after # never leaves the browser. It tells the chat window
        // which website to listen to. A wrong one gets it nowhere: messages
        // then don't arrive.
        frame.src = `${HOME}/widget#${encodeURIComponent(location.origin)}`;
        root.append(frame);
        void getPass();
      }
      if (frame) frame.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      button.setAttribute("aria-label", open ? "Close the chat" : `Open the chat with ${look.name}`);
      path.setAttribute("d", open ? ICONS.close : ICONS.chat);
      if (open && byClick) {
        focusWanted = true;
        deliver();
      }
      if (!open) button.focus();
    }

    window.addEventListener("message", (event) => {
      // Exactly our chat window, from exactly our address.
      if (event.origin !== HOME || !frame || event.source !== frame.contentWindow) return;
      const type = event.data?.type;
      if (type === "citedesk:ready") {
        ready = true;
        deliver();
      } else if (type === "citedesk:close") {
        show(false, false);
      } else if (type === "citedesk:renew") {
        void getPass();
      }
    });
    button.addEventListener("click", () => show(!isOpen, true));
    root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && isOpen) show(false, false);
    });

    document.body.append(host);
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-label", `Open the chat with ${look.name}`);
    path.setAttribute("d", ICONS.chat);
    // The chat follows from page to page. Not on a phone, where it would
    // cover the page somebody just went to.
    if (wasOpen() && !matchMedia(PHONE).matches) show(true, false);
  }

  async function start() {
    try {
      const response = await fetch(`${HOME}/api/widget/look/${key}`, { credentials: "omit" });
      const look = await response.json();
      if (look.on && /^#[0-9a-f]{6}$/.test(look.color)) draw(look);
      else console.warn("CiteDesk: this chat is switched off, or the key is wrong.");
    } catch {
      // Our server can't be reached. The shop's page is fine without the bubble.
    }
  }
  if (document.body) void start();
  else document.addEventListener("DOMContentLoaded", start);
})();
