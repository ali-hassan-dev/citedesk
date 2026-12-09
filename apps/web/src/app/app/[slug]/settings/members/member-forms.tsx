"use client";

import { useActionState, useState } from "react";
import { FormMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { buttonClass, inputClass, labelClass } from "@/components/ui";
import { IDLE } from "@/lib/action-state";
import { ROLE_LABELS, type WorkspaceRole } from "@/lib/auth/permissions";
import { changeRole, inviteMember, removeMember, revokeInvite } from "./actions";

// The small forms on the members page. Each one calls a Server Action and
// shows its result inline. Buttons are only rendered for people whose role
// allows the action, but the server checks again on every submit.

/** Asks for confirmation before a destructive submit. */
function confirmSubmit(message: string) {
  return (event: React.FormEvent<HTMLFormElement>) => {
    if (!window.confirm(message)) event.preventDefault();
  };
}

export function InviteForm({ workspaceId }: { workspaceId: string }) {
  const [state, formAction] = useActionState(inviteMember, IDLE);

  return (
    <div className="space-y-3">
      <form action={formAction} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <div className="min-w-56 flex-1 space-y-1">
          <label htmlFor="invite-email" className={labelClass}>
            Email
          </label>
          <input
            id="invite-email"
            name="email"
            type="email"
            required
            className={inputClass}
            placeholder="teammate@company.com"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="invite-role" className={labelClass}>
            Role
          </label>
          <select id="invite-role" name="role" defaultValue="agent" className={inputClass}>
            <option value="agent">Agent: answers handoffs</option>
            <option value="admin">Admin: manages the workspace</option>
          </select>
        </div>
        <SubmitButton pendingText="Sending...">Send invite</SubmitButton>
      </form>
      <FormMessage state={state} />
      {state.inviteLink ? <CopyLink link={state.inviteLink} /> : null}
    </div>
  );
}

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor="invite-link" className="sr-only">
        Invite link
      </label>
      <input
        id="invite-link"
        readOnly
        value={link}
        onFocus={(event) => event.currentTarget.select()}
        className={`${inputClass} min-w-0 flex-1 font-mono text-xs`}
      />
      <button
        type="button"
        className={buttonClass("secondary")}
        onClick={async () => {
          await navigator.clipboard.writeText(link);
          setCopied(true);
        }}
      >
        {copied ? "Copied" : "Copy link"}
      </button>
    </div>
  );
}

export function RoleForm({
  workspaceId,
  userId,
  name,
  role,
  options,
}: {
  workspaceId: string;
  userId: string;
  name: string;
  role: WorkspaceRole;
  options: WorkspaceRole[];
}) {
  const [state, formAction] = useActionState(changeRole, IDLE);
  const selectId = `role-${userId}`;

  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="userId" value={userId} />
      <label htmlFor={selectId} className="sr-only">
        Role for {name}
      </label>
      <select id={selectId} name="role" defaultValue={role} className={`${inputClass} w-auto py-1.5`}>
        {options.map((option) => (
          <option key={option} value={option}>
            {ROLE_LABELS[option]}
          </option>
        ))}
      </select>
      <SubmitButton variant="secondary" pendingText="Saving..." className="py-1.5">
        Save
      </SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}

export function RemoveMemberForm({
  workspaceId,
  userId,
  name,
}: {
  workspaceId: string;
  userId: string;
  name: string;
}) {
  const [state, formAction] = useActionState(removeMember, IDLE);

  return (
    <form
      action={formAction}
      onSubmit={confirmSubmit(`Remove ${name} from this workspace?`)}
      className="flex items-center gap-2"
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="userId" value={userId} />
      <SubmitButton variant="danger" pendingText="Removing..." className="py-1.5">
        Remove<span className="sr-only"> {name}</span>
      </SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}

export function RevokeInviteForm({
  workspaceId,
  inviteId,
  email,
}: {
  workspaceId: string;
  inviteId: string;
  email: string;
}) {
  const [state, formAction] = useActionState(revokeInvite, IDLE);

  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="inviteId" value={inviteId} />
      <SubmitButton variant="ghost" pendingText="Revoking..." className="py-1.5">
        Revoke<span className="sr-only"> invite for {email}</span>
      </SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}

export function LeaveForm({
  workspaceId,
  userId,
  workspaceName,
}: {
  workspaceId: string;
  userId: string;
  workspaceName: string;
}) {
  const [state, formAction] = useActionState(removeMember, IDLE);

  return (
    <form
      action={formAction}
      onSubmit={confirmSubmit(`Leave ${workspaceName}? You will lose access straight away.`)}
      className="space-y-2"
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="userId" value={userId} />
      <SubmitButton variant="danger" pendingText="Leaving...">
        Leave workspace
      </SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}
