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
  processing: "Checking",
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
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  empty_file: "This file is empty.",
  wrong_type: "This isn't a real PDF, Markdown or text file. Check the file and upload it again.",
  damaged_file: "This PDF looks damaged or cut off. Export it again and upload the new copy.",
  not_utf8: "This text file isn't saved as UTF-8. Save it as UTF-8 and upload it again.",
  too_large: "This file is over 10 MB.",
  storage_limit: "This workspace is out of storage space. Delete a document to make room.",
  duplicate: "This is the same file as a document you already have.",
  file_missing: "The file never arrived. Upload it again.",
  upload_expired: "The upload didn't finish within 2 hours. Upload it again.",
  processing_failed: "We couldn't check this file after 3 tries. Try again.",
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

/** Still moving through the pipeline. */
export function isInProgress(status: DocumentStatus): boolean {
  return status === "uploading" || status === "queued" || status === "processing";
}
