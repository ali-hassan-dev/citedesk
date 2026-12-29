import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CopyField } from "@/components/copy-field";
import { Skeleton } from "@/components/skeleton";
import { cardClass } from "@/components/ui";
import { canManageWidget } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { listDocuments } from "@/lib/documents/server";
import { siteUrl } from "@/lib/env";
import { getWidget, getWidgetUsage, listStarters } from "@/lib/widget/dashboard";
import { getWorkspaceBySlug } from "@/lib/workspaces";
import { CreateWidgetForm, StartersForm, WidgetSettingsForm } from "./widget-forms";

export const metadata: Metadata = { title: "Widget" };

export default function WidgetSettingsPage({ params }: PageProps<"/app/[slug]/widget">) {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <Widget params={params} />
    </Suspense>
  );
}

async function Widget({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await requireUser(`/app/${slug}/widget`);
  const workspace = await getWorkspaceBySlug(slug);
  if (!workspace) notFound();

  if (!canManageWidget(workspace.role)) {
    return <p className="text-zinc-600">Only owners and admins can change the chat on your website.</p>;
  }

  const widget = await getWidget(workspace.id);
  if (!widget) {
    return (
      <section className={`${cardClass} max-w-xl space-y-4`}>
        <h2 className="text-lg font-semibold">Put the chat on your website</h2>
        <p className="text-zinc-600">
          A round button in the corner of your pages opens a chat. It answers your visitors from your documents, with its
          sources, and says so when it isn&apos;t sure. You add it with one line of code.
        </p>
        <CreateWidgetForm workspaceId={workspace.id} />
      </section>
    );
  }

  const [documents, starters, usage] = await Promise.all([
    listDocuments(workspace.id),
    listStarters(workspace.id),
    getWidgetUsage(workspace.id),
  ]);
  const readable = documents.filter((document) => document.indexedAt !== null).map((document) => document.name);
  const home = new URL(siteUrl("/")).origin;

  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <section aria-labelledby="settings-heading" className={`${cardClass} space-y-5`}>
        <h2 id="settings-heading" className="text-lg font-semibold">
          Settings
        </h2>
        <WidgetSettingsForm workspaceId={workspace.id} widget={widget} documents={readable} />
      </section>

      <div className="space-y-6">
        <section aria-labelledby="use-heading" className={`${cardClass} space-y-2`}>
          <h2 id="use-heading" className="text-lg font-semibold">
            Today
          </h2>
          <p data-testid="usage">
            {usage?.questions ?? 0} {usage?.questions === 1 ? "question" : "questions"} from visitors.{" "}
            {usage?.percent ?? 0}% of the AI allowance for your website used.
          </p>
          {usage && !usage.hasRoom ? (
            <p className="text-sm text-amber-800">
              There is no room for another question today. Visitors are told when they can ask again, and the starter
              questions keep working.
            </p>
          ) : null}
          <p className="text-sm text-zinc-600">Every day starts at 00:00 UTC.</p>
        </section>

        <section aria-labelledby="starters-heading" className={`${cardClass} space-y-4`}>
          <div className="space-y-1">
            <h2 id="starters-heading" className="text-lg font-semibold">
              Starter questions
            </h2>
            <p className="text-sm text-zinc-600">
              Buttons that visitors see when the chat opens. Get each answer once and read it. Visitors then see that
              answer at once, and it uses no allowance. When a document changes, the saved answers are removed, so
              nobody reads an old one.
            </p>
          </div>
          <StartersForm workspaceId={workspace.id} starters={starters} />
        </section>

        <section aria-labelledby="install-heading" className={`${cardClass} space-y-4`}>
          <h2 id="install-heading" className="text-lg font-semibold">
            Add it to your website
          </h2>
          <p className="text-sm text-zinc-600">
            Paste this line into the HTML of every page that should show the chat, right before{" "}
            <code className="font-mono">&lt;/body&gt;</code>. The key in it isn&apos;t a secret.
          </p>
          <CopyField
            id="widget-code"
            label="Line of code"
            value={`<script src="${home}/widget.js" data-key="${widget.publicKey}" async></script>`}
            button="Copy"
          />
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">If your website runs on WordPress</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-zinc-600">
              <li>In WordPress, open Appearance, then Editor, then Patterns, then Footer.</li>
              <li>Open the footer that your pages use.</li>
              <li>Click the plus button at the top, search for &quot;Custom HTML&quot; and add it.</li>
              <li>Click &quot;Edit HTML&quot;, paste the line, then click Update and Save.</li>
            </ol>
            <p className="mt-2 text-zinc-600">
              Tried with WordPress 7.2 and a block theme. If Appearance has no Editor, your theme is an older kind. Ask
              the person who looks after your website to add the line before{" "}
              <code className="font-mono">&lt;/body&gt;</code>.
            </p>
          </details>
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">If your website has a content security policy</summary>
            <p className="mt-2 text-zinc-600">
              Some websites list the addresses their pages may load from. Add ours to these three lists, and nothing
              else:
            </p>
            <pre className="mt-2 overflow-x-auto rounded-md bg-zinc-100 p-3 font-mono text-xs">
              {["script-src", "connect-src", "frame-src"].map((list) => `${list} ${home};`).join("\n")}
            </pre>
          </details>
          <p className="text-sm text-zinc-600">
            To check your answers first, ask a few questions in the{" "}
            <Link href={`/app/${workspace.slug}/playground`} className="underline">
              Playground
            </Link>
            .
          </p>
        </section>
      </div>
    </div>
  );
}
