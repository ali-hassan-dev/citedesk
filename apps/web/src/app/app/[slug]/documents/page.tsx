import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Skeleton } from "@/components/skeleton";
import { cardClass } from "@/components/ui";
import { canManageDocuments } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { formatBytes } from "@/lib/documents/files";
import { type DocumentUsage, getDocumentUsage, listDocuments } from "@/lib/documents/server";
import { getWorkspaceBySlug } from "@/lib/workspaces";
import { DocumentList } from "./document-list";
import { DocumentUploader } from "./document-uploader";
import { WebPageImporter } from "./web-page-importer";

export const metadata: Metadata = { title: "Documents" };

export default function DocumentsPage({ params }: PageProps<"/app/[slug]/documents">) {
  return (
    <Suspense fallback={<Skeleton className="h-64" />}>
      <Documents params={params} />
    </Suspense>
  );
}

async function Documents({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await requireUser(`/app/${slug}/documents`);
  const workspace = await getWorkspaceBySlug(slug);
  if (!workspace) notFound();

  const [documents, usage] = await Promise.all([listDocuments(workspace.id), getDocumentUsage(workspace.id)]);
  const canManage = canManageDocuments(workspace.role);

  return (
    <div className="space-y-8">
      {usage ? <UsageMeters usage={usage} /> : null}

      {canManage ? (
        <section aria-labelledby="add-heading" className={`${cardClass} space-y-3`}>
          <h2 id="add-heading" className="text-lg font-semibold">
            Add documents
          </h2>
          <p className="text-sm text-zinc-600">
            Your bot answers from these files and web pages. Each one is checked, split into sections and indexed for
            search, then marked Ready.
          </p>
          <DocumentUploader workspaceId={workspace.id} />
          <WebPageImporter workspaceId={workspace.id} />
        </section>
      ) : (
        <p className="text-sm text-zinc-600">Owners and admins add and remove documents. You can see what is here.</p>
      )}

      <section aria-labelledby="documents-heading" className="space-y-3">
        <DocumentList workspaceId={workspace.id} initialRows={documents} canManage={canManage} />
      </section>
    </div>
  );
}

function UsageMeters({ usage }: { usage: DocumentUsage }) {
  const meters = [
    {
      label: "Documents",
      value: `${usage.documentCount} of ${usage.maxDocuments}`,
      used: usage.documentCount / usage.maxDocuments,
    },
    {
      label: "Storage",
      value: `${formatBytes(usage.totalBytes)} of ${formatBytes(usage.maxTotalBytes)}`,
      used: usage.totalBytes / usage.maxTotalBytes,
    },
    {
      label: "Search sections",
      value: `${usage.sectionCount.toLocaleString("en")} of ${usage.maxSections.toLocaleString("en")}`,
      used: usage.sectionCount / usage.maxSections,
    },
  ];

  return (
    <dl className="grid gap-4 sm:grid-cols-3">
      {meters.map((meter) => {
        const percent = Math.min(100, Math.round(meter.used * 100));
        return (
          <div key={meter.label} className={`${cardClass} space-y-2`}>
            <dt className="text-sm text-zinc-600">{meter.label}</dt>
            <dd className="text-xl font-semibold">{meter.value}</dd>
            <dd>
              <div
                role="meter"
                aria-label={`${meter.label} used`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-1.5 overflow-hidden rounded-full bg-zinc-100"
              >
                <div
                  className={`h-full rounded-full ${percent >= 90 ? "bg-red-600" : "bg-zinc-900"}`}
                  style={{ width: `${percent}%` }}
                />
              </div>
            </dd>
          </div>
        );
      })}
      <p className="text-xs text-zinc-500 sm:col-span-3">
        Up to {usage.maxUploadsPerHour} uploads and page imports per person per hour.
      </p>
    </dl>
  );
}
