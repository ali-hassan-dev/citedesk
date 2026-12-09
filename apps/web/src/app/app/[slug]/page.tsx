import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Skeleton } from "@/components/skeleton";
import { cardClass } from "@/components/ui";
import { ROLE_LABELS } from "@/lib/auth/permissions";
import { getWorkspaceBySlug, listMembers } from "@/lib/workspaces";

export const metadata: Metadata = { title: "Overview" };

export default function WorkspaceOverviewPage({ params }: PageProps<"/app/[slug]">) {
  return (
    <Suspense fallback={<Skeleton className="h-40" />}>
      <Overview params={params} />
    </Suspense>
  );
}

async function Overview({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const workspace = await getWorkspaceBySlug(slug);
  if (!workspace) notFound();
  const members = await listMembers(workspace.id);

  const stats = [
    { label: "Your role", value: ROLE_LABELS[workspace.role] },
    { label: "Members", value: String(members.length) },
    { label: "Plan", value: workspace.plan === "pro" ? "Pro" : "Free" },
  ];

  return (
    <div className="space-y-6">
      <dl className="grid gap-4 sm:grid-cols-3">
        {stats.map((stat) => (
          <div key={stat.label} className={cardClass}>
            <dt className="text-sm text-zinc-600">{stat.label}</dt>
            <dd className="mt-1 text-2xl font-semibold">{stat.value}</dd>
          </div>
        ))}
      </dl>
      <section className={`${cardClass} space-y-2`}>
        <h2 className="text-lg font-semibold">Knowledge base</h2>
        <p className="text-zinc-600">
          Document upload isn&apos;t built yet. This is where you&apos;ll add the help articles your bot
          answers from.
        </p>
      </section>
    </div>
  );
}
