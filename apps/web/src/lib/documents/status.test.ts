import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type DocumentRow, applyStatusBroadcast, isStatusBroadcast } from "./rows";
import { ERROR_CODES, canReindex, canRetry, describeError, describeIndex, describeProgress } from "./status";

describe("error codes", () => {
  it.each(ERROR_CODES)("%s has its own friendly message", (code) => {
    const message = describeError(code);
    expect(message).not.toContain("Something went wrong");
    expect(message).not.toMatch(/_/);
  });

  it("names the original document for duplicates", () => {
    expect(describeError("duplicate", "Returns policy.pdf")).toBe('This is the same file as "Returns policy.pdf".');
  });

  it("falls back to a general message for unknown codes", () => {
    expect(describeError("toString")).toContain("Something went wrong");
    expect(describeError(null)).toContain("Something went wrong");
  });

  it("uses words for web pages where a file's would be wrong", () => {
    for (const code of ERROR_CODES) {
      const isAboutFiles = ["empty_file", "wrong_type", "damaged_file", "not_utf8", "storage_limit", "file_missing"];
      if (isAboutFiles.includes(code) || /pdf|no_text|upload/.test(code)) continue;
      expect(describeError(code, null, true)).not.toMatch(/this file|the file|upload it again/i);
    }
    expect(describeError("duplicate", "Returns", true)).toBe('This page has the same text as "Returns".');
    expect(describeError(null, null, true)).toContain("this page");
  });

  it("covers every code the database allows", () => {
    // The newest definition of the documents.error_code check constraint.
    const folder = path.resolve(import.meta.dirname, "../../../../../supabase/migrations");
    const definitions = readdirSync(folder)
      .sort()
      .map((file) => readFileSync(path.join(folder, file), "utf8"))
      .map(
        (sql) =>
          sql.match(/documents_error_code_check check \(\s*error_code in \(([^)]*)\)/)?.[1] ??
          sql.match(/error_code text check \(\s*error_code in \(([^)]*)\)/)?.[1],
      )
      .filter((found) => found !== undefined);
    const constraint = definitions.at(-1) ?? "";
    const allowed = [...constraint.matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1]).sort();
    expect(allowed.length).toBeGreaterThan(0);
    expect([...ERROR_CODES].sort()).toEqual(allowed);
  });

  it("only offers Retry after a processing failure", () => {
    expect(canRetry("failed", "processing_failed")).toBe(true);
    expect(canRetry("failed", "wrong_type")).toBe(false);
    expect(canRetry("ready", null)).toBe(false);
  });

  it("offers Retry after any failure of a web page", () => {
    expect(canRetry("failed", "page_not_found", true)).toBe(true);
    expect(canRetry("ready", null, true)).toBe(false);
  });
});

describe("live status updates", () => {
  const row: DocumentRow = {
    id: "d1",
    name: "FAQ.md",
    extension: "md",
    sizeBytes: 10,
    sourceUrl: null,
    status: "queued",
    errorCode: null,
    refreshErrorCode: null,
    duplicateOf: null,
    createdAt: "2026-12-15T10:00:00Z",
    updatedAt: "2026-12-15T10:00:00Z",
    sectionCount: null,
    indexedAt: null,
    indexDurationMs: null,
    progressDone: null,
    progressTotal: null,
  };

  it("applies a newer status", () => {
    const next = applyStatusBroadcast([row], {
      id: "d1",
      status: "ready",
      error_code: null,
      updated_at: "2026-12-15T10:00:05Z",
    });
    expect(next?.[0]?.status).toBe("ready");
  });

  it("ignores a message older than what is shown", () => {
    const rows = [{ ...row, status: "ready" as const, updatedAt: "2026-12-15T10:00:05Z" }];
    const next = applyStatusBroadcast(rows, {
      id: "d1",
      status: "processing",
      error_code: null,
      updated_at: "2026-12-15T10:00:01Z",
    });
    expect(next).toBe(rows);
  });

  it("asks for a reload when the document isn't on the page yet", () => {
    expect(applyStatusBroadcast([row], { id: "other", status: "ready", error_code: null, updated_at: "x" })).toBeNull();
  });

  it("rejects malformed messages", () => {
    expect(isStatusBroadcast({ id: "d1", status: "ready" })).toBe(false);
    expect(isStatusBroadcast(null)).toBe(false);
    expect(isStatusBroadcast({ id: "d1", status: "ready", error_code: null, updated_at: "t" })).toBe(true);
    expect(
      isStatusBroadcast({ id: "d1", status: "ready", error_code: null, updated_at: "t", section_count: "42" }),
    ).toBe(false);
  });

  it("carries indexing progress and the section count", () => {
    const indexing = applyStatusBroadcast([row], {
      id: "d1",
      status: "processing",
      error_code: null,
      updated_at: "2026-12-15T10:00:03Z",
      section_count: null,
      index_duration_ms: null,
      index_progress_done: 16,
      index_progress_total: 42,
    })!;
    expect(indexing[0]).toMatchObject({ status: "processing", progressDone: 16, progressTotal: 42 });

    const ready = applyStatusBroadcast(indexing, {
      id: "d1",
      status: "ready",
      error_code: null,
      updated_at: "2026-12-15T10:00:09Z",
      section_count: 42,
      index_duration_ms: 6100,
      index_progress_done: null,
      index_progress_total: null,
    })!;
    expect(ready[0]).toMatchObject({ status: "ready", sectionCount: 42, indexDurationMs: 6100, progressTotal: null });
  });

  it("carries why a refresh failed, and when the version in use was indexed", () => {
    const failed = {
      id: "d1",
      status: "ready",
      error_code: null,
      refresh_error_code: "page_not_found",
      indexed_at: "2026-12-14T09:00:00Z",
      updated_at: "2026-12-15T10:00:03Z",
    };
    expect(isStatusBroadcast(failed)).toBe(true);
    expect(isStatusBroadcast({ ...failed, refresh_error_code: 404 })).toBe(false);
    const [shown] = applyStatusBroadcast([row], failed)!;
    expect(shown).toMatchObject({ refreshErrorCode: "page_not_found", indexedAt: "2026-12-14T09:00:00Z" });
    // The next good version clears it.
    const [cleared] = applyStatusBroadcast([shown!], {
      ...failed,
      refresh_error_code: null,
      updated_at: "2026-12-15T10:00:09Z",
    })!;
    expect(cleared!.refreshErrorCode).toBeNull();
  });

  it("keeps indexing fields when an older-style message leaves them out", () => {
    const shown = [{ ...row, status: "ready" as const, sectionCount: 7 }];
    const next = applyStatusBroadcast(shown, { id: "d1", status: "ready", error_code: null, updated_at: "2026-12-16T00:00:00Z" });
    expect(next?.[0]?.sectionCount).toBe(7);
  });
});

describe("indexing text", () => {
  it("shows progress while sections are embedded", () => {
    expect(describeProgress(120, 420)).toBe("Indexing: 120 of 420 sections");
    expect(describeProgress(0, 1)).toBe("Indexing: 0 of 1 section");
    expect(describeProgress(9, 5)).toBe("Indexing: 5 of 5 sections");
    expect(describeProgress(null, null)).toBeNull();
    expect(describeProgress(0, 0)).toBeNull();
  });

  it("shows the section count and indexing time once Ready", () => {
    expect(describeIndex(42, 6100)).toBe("42 sections · indexed in 6.1 s");
    expect(describeIndex(1, 450)).toBe("1 section · indexed in 0.5 s");
    expect(describeIndex(800, 134_000)).toBe("800 sections · indexed in 2 min 14 s");
    expect(describeIndex(3, null)).toBe("3 sections");
    expect(describeIndex(null, 100)).toBeNull();
  });

  it("offers Re-index only for Ready documents", () => {
    expect(canReindex("ready")).toBe(true);
    expect(canReindex("processing")).toBe(false);
    expect(canReindex("failed")).toBe(false);
  });
});
