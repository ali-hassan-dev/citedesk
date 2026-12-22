// The shape of a document on the Documents page, and the query that loads it.
// Shared by the server (first load) and the browser (refetch after a live
// update), so both always show the same columns. Safe in browser components.

import { type DocumentStatus, isDocumentStatus } from "./status";

/** Columns to select. "original" is the document a duplicate copies. */
export const DOCUMENT_COLUMNS =
  "id, name, extension, size_bytes, source_url, status, error_code, refresh_error_code, created_at, updated_at, section_count, indexed_at, index_duration_ms, index_progress_done, index_progress_total, original:duplicate_of(name)" as const;

export type DocumentRow = {
  id: string;
  name: string;
  extension: string;
  /** Empty for a web page: no file is stored. */
  sizeBytes: number | null;
  /** The address of an imported web page. Empty for files. */
  sourceUrl: string | null;
  status: DocumentStatus;
  errorCode: string | null;
  /** Why the last refresh of a web page failed, while its last good version stays in use. */
  refreshErrorCode: string | null;
  duplicateOf: string | null;
  createdAt: string;
  updatedAt: string;
  /** Sections in the search index, once Ready. */
  sectionCount: number | null;
  /** When the version in use was indexed. */
  indexedAt: string | null;
  indexDurationMs: number | null;
  /** While indexing: sections embedded so far, out of the total. */
  progressDone: number | null;
  progressTotal: number | null;
};

type RawDocument = {
  id: string;
  name: string;
  extension: string;
  size_bytes: number | null;
  source_url: string | null;
  status: string;
  error_code: string | null;
  refresh_error_code: string | null;
  created_at: string;
  updated_at: string;
  section_count: number | null;
  indexed_at: string | null;
  index_duration_ms: number | null;
  index_progress_done: number | null;
  index_progress_total: number | null;
  original: { name: string } | null;
};

export function toDocumentRow(raw: RawDocument): DocumentRow {
  return {
    id: raw.id,
    name: raw.name,
    extension: raw.extension,
    sizeBytes: raw.size_bytes,
    sourceUrl: raw.source_url,
    status: isDocumentStatus(raw.status) ? raw.status : "failed",
    errorCode: raw.error_code,
    refreshErrorCode: raw.refresh_error_code,
    duplicateOf: raw.original?.name ?? null,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    sectionCount: raw.section_count,
    indexedAt: raw.indexed_at,
    indexDurationMs: raw.index_duration_ms,
    progressDone: raw.index_progress_done,
    progressTotal: raw.index_progress_total,
  };
}

/**
 * A status update broadcast by the database (see private.broadcast_document_change).
 * The fields after updated_at arrived in Stage 3; a message without them leaves them as they were.
 */
export type StatusBroadcast = {
  id: string;
  status: string;
  error_code: string | null;
  updated_at: string;
  refresh_error_code?: string | null;
  indexed_at?: string | null;
  section_count?: number | null;
  index_duration_ms?: number | null;
  index_progress_done?: number | null;
  index_progress_total?: number | null;
};

const OPTIONAL_TEXTS = ["refresh_error_code", "indexed_at"] as const;
const OPTIONAL_NUMBERS = ["section_count", "index_duration_ms", "index_progress_done", "index_progress_total"] as const;

export function isStatusBroadcast(value: unknown): value is StatusBroadcast {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const isOptional = (key: string, type: "string" | "number") =>
    record[key] === undefined || record[key] === null || typeof record[key] === type;
  return (
    typeof record.id === "string" &&
    typeof record.status === "string" &&
    (record.error_code === null || typeof record.error_code === "string") &&
    typeof record.updated_at === "string" &&
    OPTIONAL_TEXTS.every((key) => isOptional(key, "string")) &&
    OPTIONAL_NUMBERS.every((key) => isOptional(key, "number"))
  );
}

/** The live fields of a row, taken from a broadcast. */
function liveFields(message: StatusBroadcast, current: DocumentRow): Partial<DocumentRow> {
  return {
    status: isDocumentStatus(message.status) ? message.status : current.status,
    errorCode: message.error_code,
    refreshErrorCode: message.refresh_error_code === undefined ? current.refreshErrorCode : message.refresh_error_code,
    indexedAt: message.indexed_at === undefined ? current.indexedAt : message.indexed_at,
    updatedAt: message.updated_at,
    sectionCount: message.section_count === undefined ? current.sectionCount : message.section_count,
    indexDurationMs: message.index_duration_ms === undefined ? current.indexDurationMs : message.index_duration_ms,
    progressDone: message.index_progress_done === undefined ? current.progressDone : message.index_progress_done,
    progressTotal: message.index_progress_total === undefined ? current.progressTotal : message.index_progress_total,
  };
}

const time = (value: string) => new Date(value).getTime();

/**
 * Whether a live update isn't enough and the row has to be read again.
 * Updates never carry names, so a document this page hasn't seen, the
 * original of a duplicate, and the new title of a web page are fetched.
 */
export function needsFetch(rows: DocumentRow[], message: StatusBroadcast): boolean {
  const row = rows.find((item) => item.id === message.id);
  if (!row) return true;
  if (message.error_code === "duplicate" || message.refresh_error_code === "duplicate") return true;
  return row.sourceUrl !== null && message.status === "ready";
}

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
    return {
      ...row,
      status: live.status,
      errorCode: live.errorCode,
      refreshErrorCode: live.refreshErrorCode,
      updatedAt: live.updatedAt,
      sectionCount: live.sectionCount,
      indexedAt: live.indexedAt,
      indexDurationMs: live.indexDurationMs,
      progressDone: live.progressDone,
      progressTotal: live.progressTotal,
    };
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
  next[index] = { ...current, ...liveFields(message, current) };
  return next;
}
