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

const time = (value: string) => new Date(value).getTime();

/**
 * Adds a row fetched on its own (a document this page hadn't seen yet), or
 * replaces the one already shown if the fetched copy is at least as new.
 * The list stays newest first.
 */
export function upsertRow(rows: DocumentRow[], row: DocumentRow): DocumentRow[] {
  const index = rows.findIndex((item) => item.id === row.id);
  if (index !== -1) {
    if (time(row.updatedAt) < time(rows[index]!.updatedAt)) return rows;
    const next = [...rows];
    next[index] = row;
    return next;
  }
  const position = rows.findIndex((item) => time(item.createdAt) < time(row.createdAt));
  const next = [...rows];
  next.splice(position === -1 ? next.length : position, 0, row);
  return next;
}

export function removeRow(rows: DocumentRow[], id: string): DocumentRow[] {
  return rows.some((row) => row.id === id) ? rows.filter((row) => row.id !== id) : rows;
}

/**
 * A fresh list from the server decides which documents exist. A live update
 * can be newer than the server's copy of a row, though (the server read it a
 * moment before the status changed), so the newer of the two wins.
 */
export function mergeServerRows(serverRows: DocumentRow[], shown: DocumentRow[]): DocumentRow[] {
  const byId = new Map(shown.map((row) => [row.id, row]));
  return serverRows.map((row) => {
    const live = byId.get(row.id);
    if (!live || time(live.updatedAt) <= time(row.updatedAt)) return row;
    return { ...row, status: live.status, errorCode: live.errorCode, updatedAt: live.updatedAt };
  });
}

/**
 * Applies a broadcast to the list. Returns null when the document isn't in
 * the list yet (just uploaded, here or by someone else), so the caller
 * fetches that row. An older message never overwrites a newer state.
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
