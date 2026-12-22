import { describe, expect, it } from "vitest";
import { type DocumentRow, mergeServerRows, needsFetch, removeRow, upsertRow } from "./rows";

function row(id: string, createdAt: string, overrides: Partial<DocumentRow> = {}): DocumentRow {
  return {
    id,
    name: `${id}.pdf`,
    extension: "pdf",
    sizeBytes: 100,
    sourceUrl: null,
    status: "queued",
    errorCode: null,
    refreshErrorCode: null,
    duplicateOf: null,
    createdAt,
    updatedAt: createdAt,
    sectionCount: null,
    indexedAt: null,
    indexDurationMs: null,
    progressDone: null,
    progressTotal: null,
    ...overrides,
  };
}

const older = row("a", "2026-12-15T10:00:00Z");
const newer = row("b", "2026-12-15T11:00:00Z");

describe("upsertRow", () => {
  it("adds an unseen document in date order, newest first", () => {
    const middle = row("m", "2026-12-15T10:30:00Z");
    expect(upsertRow([newer, older], middle).map((item) => item.id)).toEqual(["b", "m", "a"]);
    expect(upsertRow([newer], older).map((item) => item.id)).toEqual(["b", "a"]);
    expect(upsertRow([], older)).toEqual([older]);
  });

  it("replaces a shown row with a copy that is at least as new", () => {
    const named = { ...older, status: "failed" as const, errorCode: "duplicate", duplicateOf: "Original.pdf" };
    expect(upsertRow([newer, older], named)[1]).toBe(named);
  });

  it("keeps the shown row when the fetched copy is older", () => {
    const shown = { ...older, status: "ready" as const, updatedAt: "2026-12-15T10:05:00Z" };
    const rows = [shown];
    expect(upsertRow(rows, older)).toBe(rows);
  });
});

describe("removeRow", () => {
  it("removes the row with that id, and returns the same list when it isn't there", () => {
    expect(removeRow([newer, older], "a")).toEqual([newer]);
    const rows = [newer];
    expect(removeRow(rows, "missing")).toBe(rows);
  });
});

describe("needsFetch", () => {
  const page = row("p", "2026-12-15T10:00:00Z", { extension: "html", sizeBytes: null, sourceUrl: "https://example.com/" });
  const message = (id: string, status: string, codes: { error_code?: string; refresh_error_code?: string } = {}) => ({
    id,
    status,
    updated_at: "2026-12-15T10:05:00Z",
    error_code: null,
    ...codes,
  });

  it("fetches documents this page hasn't seen, and duplicates, to name the original", () => {
    expect(needsFetch([older], message("new", "queued"))).toBe(true);
    expect(needsFetch([older], message("a", "failed", { error_code: "duplicate" }))).toBe(true);
    expect(needsFetch([page], message("p", "ready", { refresh_error_code: "duplicate" }))).toBe(true);
  });

  it("fetches a web page that became Ready, because its title may be new", () => {
    expect(needsFetch([page], message("p", "ready"))).toBe(true);
    expect(needsFetch([page], message("p", "processing"))).toBe(false);
    expect(needsFetch([older], message("a", "ready"))).toBe(false);
  });
});

describe("mergeServerRows", () => {
  it("takes the documents from the server list", () => {
    const shownOnly = row("gone", "2026-12-15T09:00:00Z");
    expect(mergeServerRows([newer], [newer, shownOnly])).toEqual([newer]);
  });

  it("keeps a live status that is newer than the server's copy", () => {
    const live = { ...older, status: "ready" as const, updatedAt: "2026-12-15T10:05:00Z" };
    const [merged] = mergeServerRows([older], [live]);
    expect(merged).toMatchObject({ id: "a", status: "ready", updatedAt: "2026-12-15T10:05:00Z" });
  });

  it("prefers the server's copy when it is as new or newer", () => {
    const server = { ...older, status: "failed" as const, errorCode: "duplicate", duplicateOf: "Original.pdf" };
    expect(mergeServerRows([server], [older])[0]).toBe(server);
  });
});
