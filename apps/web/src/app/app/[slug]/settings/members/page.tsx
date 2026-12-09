import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { RoleBadge } from "@/components/role-badge";
import { Skeleton } from "@/components/skeleton";
import { cardClass } from "@/components/ui";
import { assignableRoles, canInvite, canRemoveMember } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { getWorkspaceBySlug, listMembers, listPendingInvites } from "@/lib/workspaces";
import { InviteForm, LeaveForm, RemoveMemberForm, RevokeInviteForm, RoleForm } from "./member-forms";

export const metadata: Metadata = { title: "Members" };

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

export default function MembersPage({ params }: PageProps<"/app/[slug]/settings/members">) {
  return (
    <Suspense fallback={<Skeleton className="h-64" />}>
      <Members params={params} />
    </Suspense>
  );
}

async function Members({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const user = await requireUser(`/app/${slug}/settings/members`);
  const workspace = await getWorkspaceBySlug(slug);
  if (!workspace) notFound();

  const managesTeam = canInvite(workspace.role);
  const [members, invites] = await Promise.all([
    listMembers(workspace.id),
    managesTeam ? listPendingInvites(workspace.id) : Promise.resolve([]),
  ]);

  return (
    <div className="space-y-8">
      <section aria-labelledby="members-heading" className="space-y-3">
        <h2 id="members-heading" className="text-lg font-semibold">
          Members ({members.length})
        </h2>
        <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white">
          {members.map((member) => {
            const isSelf = member.userId === user.id;
            const roles = isSelf ? [] : assignableRoles(workspace.role, member.role);
            return (
              <li
                key={member.userId}
                data-testid="member-row"
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="font-medium">
                    {member.displayName}
                    {isSelf ? <span className="text-zinc-500"> (you)</span> : null}
                  </p>
                  <p className="truncate text-sm text-zinc-600">{member.email}</p>
                  <p className="text-xs text-zinc-500">Joined {dateFormat.format(new Date(member.joinedAt))}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {roles.length > 0 ? (
                    <RoleForm
                      workspaceId={workspace.id}
                      userId={member.userId}
                      name={member.displayName}
                      role={member.role}
                      options={roles}
                    />
                  ) : (
                    <RoleBadge role={member.role} />
                  )}
                  {!isSelf && canRemoveMember(workspace.role, member.role, false) ? (
                    <RemoveMemberForm workspaceId={workspace.id} userId={member.userId} name={member.displayName} />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {managesTeam ? (
        <section aria-labelledby="invite-heading" className={`${cardClass} max-w-xl space-y-3`}>
          <h2 id="invite-heading" className="text-lg font-semibold">
            Invite a teammate
          </h2>
          <p className="text-sm text-zinc-600">
            They get an email with a link. The link works once, for that email address, and expires in 7
            days.
          </p>
          <InviteForm workspaceId={workspace.id} />
        </section>
      ) : null}

      {managesTeam && invites.length > 0 ? (
        <section aria-labelledby="pending-heading" className="space-y-3">
          <h2 id="pending-heading" className="text-lg font-semibold">
            Pending invites
          </h2>
          <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white">
            {invites.map((invite) => (
              <li key={invite.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="font-medium">{invite.email}</p>
                  <p className="text-xs text-zinc-500">
                    {invite.expired ? "Expired" : `Expires ${dateFormat.format(new Date(invite.expiresAt))}`}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <RoleBadge role={invite.role} />
                  <RevokeInviteForm workspaceId={workspace.id} inviteId={invite.id} email={invite.email} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="leave-heading" className="space-y-2">
        <h2 id="leave-heading" className="text-lg font-semibold">
          Leave workspace
        </h2>
        <p className="text-sm text-zinc-600">
          You lose access straight away. A workspace always keeps at least one owner.
        </p>
        <LeaveForm workspaceId={workspace.id} userId={user.id} workspaceName={workspace.name} />
      </section>
    </div>
  );
}
