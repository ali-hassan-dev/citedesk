// Which files CiteDesk accepts, and the content type each one is stored with.
// Safe to import from browser components.
//
// The content type always comes from the extension, never from the browser's
// guess (file.type), so a file can't be stored under a type we didn't choose.
// The database and the ingest service check the same rules again.

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export const CONTENT_TYPES = {
  pdf: "application/pdf",
  md: "text/markdown",
  txt: "text/plain",
} as const;

export type DocumentExtension = keyof typeof CONTENT_TYPES;

export const ACCEPT_ATTRIBUTE = ".pdf,.md,.txt,application/pdf,text/markdown,text/plain";

/** The lower-case extension if we accept it, otherwise null. */
export function extensionOf(fileName: string): DocumentExtension | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  const extension = match?.[1]?.toLowerCase();
  if (extension === "markdown") return "md";
  return extension && Object.hasOwn(CONTENT_TYPES, extension) ? (extension as DocumentExtension) : null;
}

export function contentTypeFor(extension: DocumentExtension): string {
  return CONTENT_TYPES[extension];
}

/** "2.4 MB", "830 KB", "12 bytes". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** Checks a file before any upload starts, so obvious mistakes fail at once. */
export function checkFileBeforeUpload(file: { name: string; size: number }): string | null {
  if (!extensionOf(file.name)) return `${file.name}: only PDF, Markdown (.md) and text (.txt) files can be added.`;
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_FILE_BYTES) return `${file.name} is ${formatBytes(file.size)}. Files can be at most 10 MB.`;
  return null;
}
