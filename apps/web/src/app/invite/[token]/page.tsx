import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Logo } from "@/components/logo";
import { Skeleton } from "@/components/skeleton";
import { buttonClass, cardClass } from "@/components/ui";
import { ROLE_LABELS } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { looksLikeInviteToken } from "@/lib/invites/token";
import { createClient } from "@/lib/supabase/server";
import { AcceptInviteForm } from "./accept-invite-form";

export const metadata: Metadata = { title: "Invitation" };

export default function InvitePage({ params }: PageProps<"/invite/[token]">) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
      <Link href="/" className="self-start">
        <Logo />
      </Link>
      <div className={`${cardClass} space-y-4`}>
        <Suspense fallback={<Skeleton className="h-28" />}>
          <Invite params={params} />
        </Suspense>
      </div>
    </main>
  );
}

async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const user = await requireUser(`/invite/${token}`);

  if (!looksLikeInviteToken(token)) return <InvalidInvite />;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_invite_preview", { p_token: token });
  if (error) throw error;

  const invite = data[0];
  if (!invite) return <InvalidInvite />;

  if (invite.expired) {
    return (
      <Message title="This invite has expired">
        Ask whoever invited you to {invite.workspace_name} to send a new one.
      </Message>
    );
  }

  if (invite.email !== user.email.toLowerCase()) {
    return (
      <div className="space-y-3">
        <h1 className="text-xl font-semibold">This invite is for someone else</h1>
        <p className="text-zinc-600">
          It was sent to <strong>{invite.email}</strong>, but you&apos;re signed in as{" "}
          <strong>{user.email}</strong>. Sign out, then open the link again and sign in with the invited
          address.
        </p>
        <form action="/auth/signout" method="post">
          <button type="submit" className={buttonClass("secondary")}>
            Sign out
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Join {invite.workspace_name}</h1>
        <p className="text-zinc-600">
          You&apos;ve been invited as <strong>{ROLE_LABELS[invite.role].toLowerCase()}</strong>.
        </p>
      </div>
      <AcceptInviteForm token={token} />
    </div>
  );
}

function InvalidInvite() {
  return (
    <Message title="This invite link doesn't work">
      It may have been used already, revoked, or copied incompletely. Ask for a new invite.
    </Message>
  );
}

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-zinc-600">{children}</p>
      <Link href="/app" className={buttonClass("secondary")}>
        Go to your workspaces
      </Link>
    </div>
  );
}
