import { ROLE_LABELS, type WorkspaceRole } from "@/lib/auth/permissions";

const styles: Record<WorkspaceRole, string> = {
  owner: "bg-zinc-900 text-white",
  admin: "bg-zinc-200 text-zinc-900",
  agent: "bg-white text-zinc-700 ring-1 ring-inset ring-zinc-300",
};

export function RoleBadge({ role }: { role: WorkspaceRole }) {
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${styles[role]}`}>
      {ROLE_LABELS[role]}
    </span>
  );
}
