"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { FormMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { IDLE } from "@/lib/action-state";
import { formatBytes } from "@/lib/documents/files";
import { type DocumentRow, applyStatusBroadcast, isStatusBroadcast } from "@/lib/documents/rows";
import { type DocumentStatus, STATUS_LABELS, canRetry, describeError, isInProgress } from "@/lib/documents/status";
import { getBrowserClient } from "@/lib/supabase/browser";
import { deleteDocument, retryDocument } from "./actions";

// The document list with live status. The server loads the list from the
// database; this component then joins the workspace's private Realtime
// topic and applies each status change as it happens. After every
// (re)connection it reloads the list, so nothing sent while offline is lost.

// Dates are shown in UTC so the server and the browser render the same text.
const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

const STATUS_STYLES: Record<DocumentStatus, string> = {
  uploading: "bg-zinc-100 text-zinc-700",
  queued: "bg-zinc-100 text-zinc-700",
  processing: "bg-amber-100 text-amber-800",
  ready: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-800",
};

export function DocumentList({
  workspaceId,
  initialRows,
  canManage,
}: {
  workspaceId: string;
  initialRows: DocumentRow[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [rows, setRows] = useState(initialRows);
  const [serverRows, setServerRows] = useState(initialRows);
  const [live, setLive] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const rowsRef = useRef(rows);

  // A fresh list from the server (after an action or a reload) replaces ours.
  // Adjusting state while rendering, as React recommends, avoids a second render.
  if (initialRows !== serverRows) {
    setServerRows(initialRows);
    setRows(initialRows);
  }
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  useEffect(() => {
    const supabase = getBrowserClient();
    let channel: RealtimeChannel | null = null;
    let cancelled = false;

    async function connect() {
      // Private channels check the user's login token against the RLS
      // policy on realtime.messages: only members get this topic.
      await supabase.realtime.setAuth();
      if (cancelled) return;
      channel = supabase
        .channel(`workspace:${workspaceId}:documents`, { config: { private: true } })
        .on("broadcast", { event: "document_status" }, ({ payload }) => {
          if (!isStatusBroadcast(payload)) return;
          const current = rowsRef.current;
          const next = applyStatusBroadcast(current, payload);
          if (next === null) {
            // A document this page hasn't seen yet, added by someone else.
            router.refresh();
            return;
          }
          if (next === current) return;
          rowsRef.current = next;
          setRows(next);
          const row = next.find((item) => item.id === payload.id);
          if (row) {
            const reason = row.status === "failed" ? ` ${describeError(row.errorCode, row.duplicateOf)}` : "";
            setAnnouncement(`${row.name}: ${STATUS_LABELS[row.status]}.${reason}`);
          }
        })
        .on("broadcast", { event: "document_deleted" }, () => router.refresh())
        .subscribe((status) => {
          const connected = status === "SUBSCRIBED";
          setLive(connected);
          if (connected) router.refresh();
        });
    }

    void connect();
    return () => {
      cancelled = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [workspaceId, router]);

  return (
    <div className="space-y-3">
      <p className="text-xs text-zinc-500" data-testid="live-indicator">
        {live ? "Live: status changes appear here as they happen." : "Connecting to live updates..."}
      </p>
      <p aria-live="polite" role="status" className="sr-only" data-testid="status-announcement">
        {announcement}
      </p>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-sm text-zinc-600">
          No documents yet.
          {canManage ? " Add help articles, FAQs or policies as PDF, Markdown or text files." : null}
        </p>
      ) : (
        <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white">
          {rows.map((row) => (
            <DocumentItem key={row.id} row={row} workspaceId={workspaceId} canManage={canManage} />
          ))}
        </ul>
      )}
    </div>
  );
}

function DocumentItem({ row, workspaceId, canManage }: { row: DocumentRow; workspaceId: string; canManage: boolean }) {
  return (
    <li data-testid="document-row" className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate font-medium" title={row.name}>
          {row.name}
        </p>
        <p className="text-xs text-zinc-500">
          {row.extension.toUpperCase()} · {formatBytes(row.sizeBytes)} · Added {dateFormat.format(new Date(row.createdAt))}
        </p>
        {row.status === "failed" ? (
          <p className="text-sm text-red-700" data-testid="document-error">
            {describeError(row.errorCode, row.duplicateOf)}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span
          data-testid="document-status"
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLES[row.status]}`}
        >
          {isInProgress(row.status) ? (
            <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-current" />
          ) : null}
          {STATUS_LABELS[row.status]}
        </span>
        {canManage && canRetry(row.status, row.errorCode) ? (
          <RetryForm workspaceId={workspaceId} documentId={row.id} name={row.name} />
        ) : null}
        {canManage ? <DeleteForm workspaceId={workspaceId} documentId={row.id} name={row.name} /> : null}
      </div>
    </li>
  );
}

function RetryForm({ workspaceId, documentId, name }: { workspaceId: string; documentId: string; name: string }) {
  const [state, formAction] = useActionState(retryDocument, IDLE);
  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="documentId" value={documentId} />
      <SubmitButton variant="secondary" pendingText="Retrying..." className="px-3 py-1 text-xs">
        Retry<span className="sr-only"> {name}</span>
      </SubmitButton>
      {state.status === "error" ? <FormMessage state={state} /> : null}
    </form>
  );
}

function DeleteForm({ workspaceId, documentId, name }: { workspaceId: string; documentId: string; name: string }) {
  const [state, formAction] = useActionState(deleteDocument, IDLE);
  return (
    <form
      action={formAction}
      onSubmit={(event) => {
        if (!window.confirm(`Delete "${name}"? This can't be undone.`)) event.preventDefault();
      }}
      className="flex items-center gap-2"
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="documentId" value={documentId} />
      <SubmitButton variant="danger" pendingText="Deleting..." className="px-3 py-1 text-xs">
        Delete<span className="sr-only"> {name}</span>
      </SubmitButton>
      {state.status === "error" ? <FormMessage state={state} /> : null}
    </form>
  );
}
