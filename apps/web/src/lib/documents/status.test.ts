import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type DocumentRow, applyStatusBroadcast, isStatusBroadcast } from "./rows";
import { ERROR_CODES, canRetry, describeError } from "./status";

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

  it("covers every code the database allows", () => {
    // The documents.error_code check constraint in the Stage 2 migration.
    const migration = readFileSync(
      path.resolve(import.meta.dirname, "../../../../../supabase/migrations/20261215090000_documents.sql"),
      "utf8",
    );
    const constraint = migration.match(/error_code text check \(\s*error_code in \(([^)]*)\)/)?.[1] ?? "";
    const allowed = [...constraint.matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1]).sort();
    expect(allowed.length).toBeGreaterThan(0);
    expect([...ERROR_CODES].sort()).toEqual(allowed);
  });

  it("only offers Retry after a processing failure", () => {
    expect(canRetry("failed", "processing_failed")).toBe(true);
    expect(canRetry("failed", "wrong_type")).toBe(false);
    expect(canRetry("ready", null)).toBe(false);
  });
});

describe("live status updates", () => {
  const row: DocumentRow = {
    id: "d1",
    name: "FAQ.md",
    extension: "md",
    sizeBytes: 10,
    status: "queued",
    errorCode: null,
    duplicateOf: null,
    createdAt: "2026-12-15T10:00:00Z",
    updatedAt: "2026-12-15T10:00:00Z",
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
  });
});
