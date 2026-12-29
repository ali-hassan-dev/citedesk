import { notFound } from "next/navigation";
import { Suspense } from "react";
import { RoleBadge } from "@/components/role-badge";
import { Skeleton } from "@/components/skeleton";
import { canManageWidget } from "@/lib/auth/permissions";
import { getWorkspaceBySlug } from "@/lib/workspaces";
import { WorkspaceNav } from "./workspace-nav";

export default function WorkspaceLayout({ children, params }: LayoutProps<"/app/[slug]">) {
  return (
    <div className="space-y-6">
      <Suspense fallback={<Skeleton className="h-20" />}>
        <WorkspaceHeader params={params} />
      </Suspense>
      {children}
    </div>
  );
}

async function WorkspaceHeader({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const workspace = await getWorkspaceBySlug(slug);
  if (!workspace) notFound();

  return (
    <div className="space-y-4 border-b border-zinc-200 pb-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{workspace.name}</h1>
        <RoleBadge role={workspace.role} />
      </div>
      <WorkspaceNav slug={workspace.slug} showWidget={canManageWidget(workspace.role)} />
    </div>
  );
}
