import type { Metadata } from "next";
import { WidgetWindow } from "./widget-window";

// The chat window that public/widget.js shows in a frame on a shop's page.
// The page is the same for every shop and holds nothing private, so it is a
// static file. Everything about one shop arrives in the browser.

export const metadata: Metadata = { title: "Chat", robots: { index: false } };

export default function WidgetPage() {
  return <WidgetWindow />;
}
