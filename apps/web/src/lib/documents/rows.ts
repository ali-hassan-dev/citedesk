// The shape of a document on the Documents page, and the query that loads it.
// Shared by the server (first load) and the browser (refetch after a live
// update), so both always show the same columns. Safe in browser components.

import { type DocumentStatus, isDocumentStatus } from "./status";

/** Columns to select. "original" is the document a duplicate copies. */
export const DOCUMENT_COLUMNS =
  "id, name, extension, size_bytes, status, error_code, created_at, updated_at, original:duplicate_of(name)" as const;

export type DocumentRow = {
  id: string;
  name: string;
  extension: string;
  sizeBytes: number;
  status: DocumentStatus;
  errorCode: string | null;
  duplicateOf: string | null;
  createdAt: string;
  updatedAt: string;
};

type RawDocument = {
  id: string;
  name: string;
  extension: string;
  size_bytes: number;
  status: string;
  error_code: string | null;
  created_at: string;
  updated_at: string;
  original: { name: string } | null;
};

export function toDocumentRow(raw: RawDocument): DocumentRow {
  return {
    id: raw.id,
    name: raw.name,
    extension: raw.extension,
    sizeBytes: raw.size_bytes,
    status: isDocumentStatus(raw.status) ? raw.status : "failed",
    errorCode: raw.error_code,
    duplicateOf: raw.original?.name ?? null,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

/** A status update broadcast by the database (see private.broadcast_document_change). */
export type StatusBroadcast = {
  id: string;
  status: string;
  error_code: string | null;
  updated_at: string;
};

export function isStatusBroadcast(value: unknown): value is StatusBroadcast {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.status === "string" &&
    (record.error_code === null || typeof record.error_code === "string") &&
    typeof record.updated_at === "string"
  );
}

/**
 * Applies a broadcast to the list. Returns null when the document isn't in
 * the list yet (someone else uploaded it), so the caller reloads instead.
 * An older message never overwrites a newer state.
 */
export function applyStatusBroadcast(rows: DocumentRow[], message: StatusBroadcast): DocumentRow[] | null {
  const index = rows.findIndex((row) => row.id === message.id);
  if (index === -1) return null;
  const current = rows[index]!;
  if (new Date(message.updated_at).getTime() < new Date(current.updatedAt).getTime()) return rows;
  if (!isDocumentStatus(message.status)) return rows;
  const next = [...rows];
  next[index] = { ...current, status: message.status, errorCode: message.error_code, updatedAt: message.updated_at };
  return next;
}
