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
  "page_address",
  "page_unreachable",
  "page_not_found",
  "page_refused",
  "page_redirects",
  "page_too_large",
  "page_not_html",
  "page_no_text",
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
  page_address: "This address can't be imported. Use a public web page on a standard port (80 or 443).",
  page_unreachable: "We couldn't load this page. Check that the address opens in your browser, then try again.",
  page_not_found: "The site says there is no page at this address. It may have moved, or the address has a typing mistake.",
  page_refused: "The site didn't let us read this page. It may need a sign-in, or block automated visits.",
  page_redirects: "This address redirects more than 3 times. Import the address you end up on instead.",
  page_too_large: "This page is too big or too complex to import. The limit is 2 MB.",
  page_not_html: "This address isn't a web page. If it's a PDF or text file, download it and upload it here.",
  page_no_text:
    "We found no text on this page. Some sites only show it once their scripts run. Save the page as a PDF and upload that instead.",
};

/** The same reasons, where a web page needs different words than a file. */
const PAGE_MESSAGES: Partial<Record<ErrorCode, string>> = {
  too_large: "This page has too much text. The limit is 800 sections.",
  duplicate: "This page has the same text as a document you already have.",
  processing_failed: "We couldn't index this page after 3 tries. Try again.",
  section_limit: "The search index has no room for this page. Delete a document to make room, then try again.",
};

export function isDocumentStatus(value: string): value is DocumentStatus {
  return (DOCUMENT_STATUSES as readonly string[]).includes(value);
}

/** The reason a document failed, for people. Unknown codes get a general message. */
export function describeError(code: string | null, duplicateOf?: string | null, isPage = false): string {
  if (code === "duplicate" && duplicateOf) {
    return isPage ? `This page has the same text as "${duplicateOf}".` : `This is the same file as "${duplicateOf}".`;
  }
  if (code && Object.hasOwn(ERROR_MESSAGES, code)) {
    return (isPage && PAGE_MESSAGES[code as ErrorCode]) || ERROR_MESSAGES[code as ErrorCode];
  }
  return isPage
    ? "Something went wrong with this page. Try again."
    : "Something went wrong with this file. Delete it and upload it again.";
}

/**
 * A file is only worth retrying when the failure wasn't about the file
 * itself. A web page always is: its site may have been fixed since.
 */
export function canRetry(status: DocumentStatus, code: string | null, isPage = false): boolean {
  return status === "failed" && (isPage || code === "processing_failed");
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
