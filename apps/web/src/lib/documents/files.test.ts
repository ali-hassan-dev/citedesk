import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES, checkFileBeforeUpload, contentTypeFor, extensionOf, formatBytes } from "./files";

describe("content type from the extension", () => {
  it.each([
    ["Returns policy.pdf", "pdf", "application/pdf"],
    ["FAQ.MD", "md", "text/markdown"],
    ["notes.markdown", "md", "text/markdown"],
    ["shipping.txt", "txt", "text/plain"],
    ["  spaced name.Pdf  ", "pdf", "application/pdf"],
  ])("%s is stored as %s (%s)", (name, extension, contentType) => {
    const found = extensionOf(name);
    expect(found).toBe(extension);
    expect(found && contentTypeFor(found)).toBe(contentType);
  });

  it.each(["photo.png", "report.pdf.exe", "README", "archive.tar.gz", ".pdf.zip", "doc.docx"])(
    "refuses %s",
    (name) => {
      expect(extensionOf(name)).toBeNull();
    },
  );

  it("ignores what the browser guesses: only the name decides", () => {
    // A PNG renamed to .pdf still gets application/pdf; the ingest service
    // then reads the first bytes and fails it as the wrong type.
    expect(contentTypeFor(extensionOf("image.pdf")!)).toBe("application/pdf");
  });
});

describe("checks before uploading", () => {
  it("accepts a normal file", () => {
    expect(checkFileBeforeUpload({ name: "a.pdf", size: 1000 })).toBeNull();
  });

  it("accepts a file exactly at the limit", () => {
    expect(checkFileBeforeUpload({ name: "a.pdf", size: MAX_FILE_BYTES })).toBeNull();
  });

  it.each([
    [{ name: "a.png", size: 10 }, "only PDF, Markdown"],
    [{ name: "a.txt", size: 0 }, "is empty"],
    [{ name: "a.pdf", size: MAX_FILE_BYTES + 1 }, "at most 10 MB"],
  ])("refuses %o", (file, message) => {
    expect(checkFileBeforeUpload(file)).toContain(message);
  });
});

describe("file sizes", () => {
  it.each([
    [1, "1 byte"],
    [900, "900 bytes"],
    [2048, "2 KB"],
    [10 * 1024 * 1024, "10 MB"],
    [2.5 * 1024 * 1024, "2.5 MB"],
  ])("%d bytes reads %s", (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});
