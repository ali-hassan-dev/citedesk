import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Skeleton } from "@/components/skeleton";
import { cardClass } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { getWorkspaceBySlug } from "@/lib/workspaces";
import { SearchForm } from "./search-form";

export const metadata: Metadata = { title: "Search" };

export default function SearchPage({ params }: PageProps<"/app/[slug]/search">) {
  return (
    <Suspense fallback={<Skeleton className="h-64" />}>
      <Search params={params} />
    </Suspense>
  );
}

async function Search({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await requireUser(`/app/${slug}/search`);
  const workspace = await getWorkspaceBySlug(slug);
  if (!workspace) notFound();

  return (
    <div className="space-y-6">
      <section aria-labelledby="search-heading" className={`${cardClass} space-y-3`}>
        <h2 id="search-heading" className="text-lg font-semibold">
          Search your documents
        </h2>
        <p className="text-sm text-zinc-600">
          This is how your bot will find its sources. Each search looks for sections that mean the same as your question.
          Codes, order numbers and &quot;quoted phrases&quot; in your question also lift the sections that contain them
          exactly.
        </p>
        <SearchForm workspaceId={workspace.id} />
      </section>
    </div>
  );
}
