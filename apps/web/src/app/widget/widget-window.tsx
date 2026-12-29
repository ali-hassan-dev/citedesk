"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { buttonClass } from "@/components/ui";
import type { WidgetSession } from "@/lib/widget/session";
import { askShopForPass, listenToShop, shopAddress, tellShop } from "@/lib/widget/shop";
import { WidgetChat } from "./widget-chat";

export type RenewPass = () => Promise<string>;

const nothingToWatch = () => () => {};
const readShop = () => (window.parent === window ? null : shopAddress(window.location.hash));

/** Waits for a pass from the shop's page, then shows the chat. */
export function WidgetWindow() {
  // Undefined while the page is still the static file, null when no shop's page is around us.
  const shop = useSyncExternalStore(nothingToWatch, readShop, () => undefined);
  const [session, setSession] = useState<WidgetSession | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Goes up each time somebody opens the chat with a click.
  const [opened, setOpened] = useState(0);

  useEffect(() => {
    if (!shop) return;
    const stopListening = listenToShop(shop, (message) => {
      if (message.type === "citedesk:session") {
        setFailure(null);
        // The first one draws the chat. Later ones only bring a new pass.
        setSession((current) => current ?? message.session);
      } else if (message.type === "citedesk:failed") {
        setFailure(message.message);
      } else if (message.type === "citedesk:focus") {
        setOpened((count) => count + 1);
      }
    });
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") tellShop(shop, { type: "citedesk:close" });
    };
    window.addEventListener("keydown", closeOnEscape);
    tellShop(shop, { type: "citedesk:ready" });
    return () => {
      stopListening();
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [shop]);

  const renewPass = useCallback<RenewPass>(
    () => (shop ? askShopForPass(shop) : Promise.reject(new Error("The chat isn't connected."))),
    [shop],
  );

  if (session && shop) {
    return (
      <WidgetChat
        session={session}
        renewPass={renewPass}
        opened={opened}
        onClose={() => tellShop(shop, { type: "citedesk:close" })}
      />
    );
  }
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-4 bg-white p-6 text-center text-sm text-zinc-600">
      {shop === null ? (
        <p>This is the chat window of a CiteDesk widget. It opens from the chat bubble on a website.</p>
      ) : failure ? (
        <>
          <p role="alert" data-testid="problem">{failure}</p>
          <button
            type="button"
            className={buttonClass("secondary")}
            onClick={() => {
              setFailure(null);
              if (shop) tellShop(shop, { type: "citedesk:renew" });
            }}
          >
            Try again
          </button>
          <button type="button" className={buttonClass("ghost")} onClick={() => shop && tellShop(shop, { type: "citedesk:close" })}>
            Close
          </button>
        </>
      ) : (
        <p role="status">Connecting...</p>
      )}
    </main>
  );
}
