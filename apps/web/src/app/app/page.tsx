import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { RoleBadge } from "@/components/role-badge";
import { Skeleton } from "@/components/skeleton";
import { cardClass } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { listMyWorkspaces } from "@/lib/workspaces";
import { CreateWorkspaceForm } from "./create-workspace-form";

export const metadata: Metadata = { title: "Your workspaces" };

export default function WorkspacesPage() {
  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Your workspaces</h1>
        <p className="text-zinc-600">A workspace holds one business: its help docs, its bot and its team.</p>
      </div>

      <Suspense fallback={<Skeleton className="h-32" />}>
        <WorkspaceList />
      </Suspense>

      <section aria-labelledby="create-heading" className={`${cardClass} max-w-lg space-y-3`}>
        <h2 id="create-heading" className="text-lg font-semibold">
          Create a workspace
        </h2>
        <CreateWorkspaceForm />
      </section>
    </div>
  );
}

async function WorkspaceList() {
  await requireUser("/app");
  const workspaces = await listMyWorkspaces();

  if (workspaces.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-zinc-300 p-6 text-zinc-600">
        You&apos;re not in a workspace yet. Create one below, or open an invite link from a teammate.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white">
      {workspaces.map((workspace) => (
        <li key={workspace.id}>
          <Link
            href={`/app/${workspace.slug}`}
            className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-zinc-50"
          >
            <span className="font-medium">{workspace.name}</span>
            <RoleBadge role={workspace.role} />
          </Link>
        </li>
      ))}
    </ul>
  );
}
