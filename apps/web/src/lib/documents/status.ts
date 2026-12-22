// Document statuses and failure reasons, in words people understand.
// Safe to import from browser components.
//
// The database stores a short error_code from a fixed list. Only these
// messages are ever shown; technical details stay in the service's logs.

export const DOCUMENT_STATUSES = ["uploading", "queued", "processing", "ready", "failed"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const STATUS_LABELS: Record<DocumentStatus, string> = {
  uploading: "Uploading",
  queued: "Waiting",
  processing: "Indexing",
  ready: "Ready",
  failed: "Failed",
};

export const ERROR_CODES = [
  "empty_file",
  "wrong_type",
  "damaged_file",
  "not_utf8",
  "too_large",
  "storage_limit",
  "duplicate",
  "file_missing",
  "upload_expired",
  "processing_failed",
  "no_text",
  "encrypted_pdf",
  "unreadable_pdf",
  "section_limit",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  empty_file: "This file is empty.",
  wrong_type: "This isn't a real PDF, Markdown or text file. Check the file and upload it again.",
  damaged_file: "This PDF looks damaged or cut off. Export it again and upload the new copy.",
  not_utf8: "This text file isn't saved as UTF-8. Save it as UTF-8 and upload it again.",
  too_large: "This file is too big. The limits are 10 MB, 300 pages and 800 sections. Split it into smaller files.",
  storage_limit: "This workspace is out of storage space. Delete a document to make room.",
  duplicate: "This is the same file as a document you already have.",
  file_missing: "The file never arrived. Upload it again.",
  upload_expired: "The upload didn't finish within 2 hours. Upload it again.",
  processing_failed: "We couldn't index this file after 3 tries. Try again.",
  no_text:
    "We found no text in this PDF. If it's a scan, export it with selectable text (OCR) and upload it again.",
  encrypted_pdf: "This PDF needs a password to open. Remove the password and upload it again.",
  unreadable_pdf: "We couldn't read this PDF. Export it again (for example with Save as PDF) and upload the new copy.",
  section_limit: "The search index has no room for this document. Delete a document to make room, then upload it again.",
};

export function isDocumentStatus(value: string): value is DocumentStatus {
  return (DOCUMENT_STATUSES as readonly string[]).includes(value);
}

/** The reason a document failed, for people. Unknown codes get a general message. */
export function describeError(code: string | null, duplicateOf?: string | null): string {
  if (code === "duplicate" && duplicateOf) return `This is the same file as "${duplicateOf}".`;
  if (code && Object.hasOwn(ERROR_MESSAGES, code)) return ERROR_MESSAGES[code as ErrorCode];
  return "Something went wrong with this file. Delete it and upload it again.";
}

/** Only failures that weren't about the file itself are worth retrying. */
export function canRetry(status: DocumentStatus, code: string | null): boolean {
  return status === "failed" && code === "processing_failed";
}

/** A Ready document can be read and indexed again, for example after a model change. */
export function canReindex(status: DocumentStatus): boolean {
  return status === "ready";
}

/** Still moving through the pipeline. */
export function isInProgress(status: DocumentStatus): boolean {
  return status === "uploading" || status === "queued" || status === "processing";
}

/** "Indexing: 120 of 420 sections", while the sections are being embedded. */
export function describeProgress(done: number | null, total: number | null): string | null {
  if (total === null || done === null || total <= 0) return null;
  return `Indexing: ${Math.min(done, total)} of ${total} ${total === 1 ? "section" : "sections"}`;
}

/** "42 sections · indexed in 6.1 s", once a document is Ready. */
export function describeIndex(sectionCount: number | null, durationMs: number | null): string | null {
  if (sectionCount === null) return null;
  const sections = `${sectionCount} ${sectionCount === 1 ? "section" : "sections"}`;
  if (durationMs === null) return sections;
  return `${sections} · indexed in ${formatSeconds(durationMs)}`;
}

function formatSeconds(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}
