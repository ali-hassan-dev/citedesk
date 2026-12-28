import type { Metadata } from "next";
import { PlaygroundPage } from "./playground-page";

export const metadata: Metadata = { title: "Playground" };

export default function NewChatPage({ params }: PageProps<"/app/[slug]/playground">) {
  return <PlaygroundPage params={params.then(({ slug }) => ({ slug, chatId: null }))} />;
}
