import type { Metadata } from "next";
import { PlaygroundPage } from "../playground-page";

export const metadata: Metadata = { title: "Playground" };

export default function ChatPage({ params }: PageProps<"/app/[slug]/playground/[chatId]">) {
  return <PlaygroundPage params={params} />;
}
