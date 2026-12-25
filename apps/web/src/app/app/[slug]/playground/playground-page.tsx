import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { Skeleton } from "@/components/skeleton";
import { requireUser } from "@/lib/auth/session";
import { listChats, loadChat } from "@/lib/chat/conversations";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceBySlug } from "@/lib/workspaces";
import { Chat } from "./chat";
import { ChatList } from "./chat-list";

// A new chat and an earlier one are the same page. Only the start differs.

export function PlaygroundPage({ params }: { params: Promise<{ slug: string; chatId: string | null }> }) {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <Playground params={params} />
    </Suspense>
  );
}

async function Playground({ params }: { params: Promise<{ slug: string; chatId: string | null }> }) {
  const { slug, chatId } = await params;
  await requireUser(chatId ? `/app/${slug}/playground/${chatId}` : `/app/${slug}/playground`);
  const workspace = await getWorkspaceBySlug(slug);
  if (!workspace) notFound();
  if (chatId !== null && !z.uuid().safeParse(chatId).success) notFound();

  const supabase = await createClient();
  const [chats, messages] = await Promise.all([
    listChats(supabase, workspace.id),
    chatId ? loadChat(supabase, workspace.id, chatId) : [],
  ]);
  if (!messages) notFound();

  return (
    <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <ChatList chats={chats} workspaceId={workspace.id} slug={slug} openChatId={chatId} />
      <Chat key={chatId ?? "new"} workspaceId={workspace.id} slug={slug} chatId={chatId} initialMessages={messages} />
    </div>
  );
}
