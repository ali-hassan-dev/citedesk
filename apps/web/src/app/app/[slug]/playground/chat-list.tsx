"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState } from "react";
import { FormMessage } from "@/components/form-message";
import { IDLE, type ActionState } from "@/lib/action-state";
import type { ChatSummary } from "@/lib/chat/conversations";
import { deleteChat } from "./actions";

export function ChatList({
  chats,
  workspaceId,
  slug,
  openChatId,
}: {
  chats: ChatSummary[];
  workspaceId: string;
  slug: string;
  openChatId: string | null;
}) {
  const router = useRouter();
  const [state, dispatch, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const next = await deleteChat(previous, formData);
    if (next.status === "success" && formData.get("conversationId") === openChatId) router.push(`/app/${slug}/playground`);
    return next;
  }, IDLE);

  return (
    <section aria-labelledby="chats-heading" className="order-last space-y-3 lg:order-none">
      <h2 id="chats-heading" className="text-sm font-semibold text-zinc-700">
        Your chats
      </h2>
      {chats.length === 0 ? <p className="text-sm text-zinc-500">Your questions will show up here.</p> : null}
      <ul className="max-h-48 space-y-1 overflow-y-auto lg:max-h-[32rem]">
        {chats.map((chat) => (
          <li key={chat.id} className="group flex items-center gap-1" data-testid="chat-list-item">
            <Link
              href={`/app/${slug}/playground/${chat.id}`}
              aria-current={chat.id === openChatId ? "page" : undefined}
              title={chat.firstQuestion}
              className={`min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-sm ${
                chat.id === openChatId ? "bg-zinc-200 font-medium" : "text-zinc-700 hover:bg-zinc-100"
              }`}
            >
              {chat.firstQuestion}
            </Link>
            <form action={dispatch}>
              <input type="hidden" name="workspaceId" value={workspaceId} />
              <input type="hidden" name="conversationId" value={chat.id} />
              <button
                type="submit"
                disabled={pending}
                aria-label={`Delete the chat "${chat.firstQuestion}"`}
                className="rounded-md px-2 py-1 text-sm text-zinc-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-60"
              >
                ×
              </button>
            </form>
          </li>
        ))}
      </ul>
      {state.status === "error" ? <FormMessage state={state} /> : null}
      <p className="text-xs text-zinc-500">Only you can see these. A chat is deleted 30 days after its last message.</p>
    </section>
  );
}
