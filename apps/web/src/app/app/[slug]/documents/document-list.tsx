"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { FormMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { IDLE } from "@/lib/action-state";
import { formatBytes } from "@/lib/documents/files";
import {
  DOCUMENT_COLUMNS,
  type DocumentRow,
  type StatusBroadcast,
  applyStatusBroadcast,
  isStatusBroadcast,
  mergeServerRows,
  needsFetch,
  removeRow,
  toDocumentRow,
  upsertRow,
} from "@/lib/documents/rows";
import {
  type DocumentStatus,
  STATUS_LABELS,
  canReindex,
  canRetry,
  describeError,
  describeIndex,
  describeProgress,
  isInProgress,
} from "@/lib/documents/status";
import { getBrowserClient } from "@/lib/supabase/browser";
import { deleteDocument, reindexDocument, retryDocument } from "./actions";

// The document list with live status. The server loads the list from the
// database; this component then joins the workspace's private Realtime
// topic and applies each status change as it happens. A document it hasn't
// seen yet (just uploaded, here or by a teammate) is fetched on its own, as
// the logged-in user, so RLS still decides what comes back. After every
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

/** Why the document failed, or why its last refresh did. */
function problemOf(row: DocumentRow): string | null {
  const isPage = row.sourceUrl !== null;
  if (row.status === "failed") return describeError(row.errorCode, row.duplicateOf, isPage);
  if (row.status !== "ready" || !row.refreshErrorCode) return null;
  const version = row.indexedAt ? `the version from ${dateFormat.format(new Date(row.indexedAt))}` : "the last good version";
  return `The last refresh failed, so your bot still uses ${version}. ${describeError(row.refreshErrorCode, row.duplicateOf, isPage)}`;
}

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

  // A fresh list from the server (after an action or a reload) decides which
  // documents exist; a live status newer than the server's copy is kept.
  // Adjusting state while rendering, as React recommends, avoids a second render.
  if (initialRows !== serverRows) {
    setServerRows(initialRows);
    setRows(mergeServerRows(initialRows, rows));
  }
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  useEffect(() => {
    const supabase = getBrowserClient();
    let channel: RealtimeChannel | null = null;
    let cancelled = false;
    // Messages that arrive while a row is being fetched, applied once it lands.
    const waiting = new Map<string, StatusBroadcast[]>();

    function show(next: DocumentRow[], changedId: string) {
      if (next === rowsRef.current) return;
      const before = rowsRef.current.find((item) => item.id === changedId);
      rowsRef.current = next;
      setRows(next);
      const row = next.find((item) => item.id === changedId);
      // Progress changes every few seconds while indexing; only a new status is announced.
      if (row && row.status !== before?.status) {
        // The usage meters (sections, storage) are counted on the server.
        if (row.status === "ready" || row.status === "failed") router.refresh();
        const problem = problemOf(row);
        setAnnouncement(`${row.name}: ${STATUS_LABELS[row.status]}.${problem ? ` ${problem}` : ""}`);
      }
    }

    async function fetchRow(message: StatusBroadcast) {
      const pending = waiting.get(message.id);
      if (pending) {
        pending.push(message);
        return;
      }
      waiting.set(message.id, [message]);
      const { data } = await supabase
        .from("documents")
        .select(DOCUMENT_COLUMNS)
        .eq("workspace_id", workspaceId)
        .eq("id", message.id)
        .maybeSingle();
      const messages = waiting.get(message.id) ?? [];
      waiting.delete(message.id);
      if (cancelled) return;
      // Not found means it was deleted meanwhile, or isn't ours to see. A row
      // that is already shown still gets its new status.
      let next = data ? upsertRow(rowsRef.current, toDocumentRow(data)) : rowsRef.current;
      for (const queued of messages) next = applyStatusBroadcast(next, queued) ?? next;
      show(next, message.id);
    }

    async function connect() {
      // Private channels check the user's login token against the RLS
      // policy on realtime.messages: only members get this topic.
      await supabase.realtime.setAuth();
      if (cancelled) return;
      channel = supabase
        .channel(`workspace:${workspaceId}:documents`, { config: { private: true } })
        .on("broadcast", { event: "document_status" }, ({ payload }) => {
          if (!isStatusBroadcast(payload)) return;
          if (needsFetch(rowsRef.current, payload)) {
            void fetchRow(payload);
            return;
          }
          show(applyStatusBroadcast(rowsRef.current, payload) ?? rowsRef.current, payload.id);
        })
        .on("broadcast", { event: "document_deleted" }, ({ payload }) => {
          if (isStatusBroadcast(payload)) show(removeRow(rowsRef.current, payload.id), payload.id);
          // The usage meters are counted on the server.
          router.refresh();
        })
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
      {/* Counted here, from the live list, so it changes as documents arrive. */}
      <h2 id="documents-heading" className="text-lg font-semibold">
        Documents ({rows.length})
      </h2>
      <p className="text-xs text-zinc-500" data-testid="live-indicator">
        {live ? "Live: status changes appear here as they happen." : "Connecting to live updates..."}
      </p>
      <p aria-live="polite" role="status" className="sr-only" data-testid="status-announcement">
        {announcement}
      </p>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-sm text-zinc-600">
          No documents yet.
          {canManage ? " Add help articles, FAQs or policies as files, or import them from your website." : null}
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
  const index = describeIndex(row.sectionCount, row.indexDurationMs);
  const problem = problemOf(row);
  const progress = row.status === "processing" ? describeProgress(row.progressDone, row.progressTotal) : null;
  return (
    <li data-testid="document-row" className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
      {/* On a phone the text takes the full width and the buttons go below it. */}
      <div className="min-w-0 flex-1 basis-full space-y-1 sm:basis-0">
        <p className="truncate font-medium" title={row.name}>
          {row.name}
        </p>
        <p className="text-xs text-zinc-500">
          {row.sourceUrl === null ? row.extension.toUpperCase() : "Web page"}
          {row.sizeBytes === null ? null : ` · ${formatBytes(row.sizeBytes)}`} · Added{" "}
          {dateFormat.format(new Date(row.createdAt))}
          {index ? <span data-testid="document-index"> · {index}</span> : null}
        </p>
        {row.sourceUrl === null ? null : (
          <p className="truncate text-xs">
            <a
              href={row.sourceUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              title={row.sourceUrl}
              data-testid="document-source"
              className="text-zinc-600 underline underline-offset-2 hover:text-zinc-900"
            >
              {row.sourceUrl}
            </a>
          </p>
        )}
        {progress ? (
          <p className="text-xs text-amber-800" data-testid="document-progress">
            {progress}
          </p>
        ) : null}
        {problem ? (
          <p
            className={`text-sm ${row.status === "failed" ? "text-red-700" : "text-amber-800"}`}
            data-testid="document-error"
          >
            {problem}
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
        {canManage && canRetry(row.status, row.errorCode, row.sourceUrl !== null) ? (
          <RetryForm workspaceId={workspaceId} documentId={row.id} name={row.name} />
        ) : null}
        {canManage && canReindex(row.status) ? (
          <ReindexForm workspaceId={workspaceId} documentId={row.id} name={row.name} />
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

function ReindexForm({ workspaceId, documentId, name }: { workspaceId: string; documentId: string; name: string }) {
  const [state, formAction] = useActionState(reindexDocument, IDLE);
  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="documentId" value={documentId} />
      <SubmitButton variant="secondary" pendingText="Starting..." className="px-3 py-1 text-xs">
        Re-index<span className="sr-only"> {name}</span>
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
