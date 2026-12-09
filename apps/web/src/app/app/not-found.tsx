import Link from "next/link";
import { buttonClass } from "@/components/ui";

// Shown when a workspace doesn't exist or you aren't a member. Both cases
// look the same, so nobody can find out which workspaces exist.
export default function WorkspaceNotFound() {
  return (
    <div className="mx-auto max-w-md space-y-4 py-16 text-center">
      <h1 className="text-2xl font-semibold">Workspace not found</h1>
      <p className="text-zinc-600">It doesn&apos;t exist, or you&apos;re not a member of it.</p>
      <Link href="/app" className={buttonClass("secondary")}>
        Back to your workspaces
      </Link>
    </div>
  );
}
