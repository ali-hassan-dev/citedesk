import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type BrowserContext, type Page, expect } from "@playwright/test";

// Helpers for the document tests.
//
// Test setup that the app has no button for (making someone an agent,
// simulating a processing failure) runs as SQL inside the local database
// container. That keeps the Supabase secret key out of the web app entirely,
// tests included.

const projectId =
  readFileSync(path.resolve(import.meta.dirname, "../../../supabase/config.jsonc"), "utf8").match(
    /"project_id"\s*:\s*"([^"]+)"/,
  )?.[1] ?? "citedesk";

/** Runs SQL as the local database's admin and returns the output lines. */
export function sql(statement: string): string[] {
  const output = execFileSync("docker", ["exec", "-i", `supabase_db_${projectId}`, "psql", "-U", "postgres", "-At", "-v", "ON_ERROR_STOP=1"], {
    input: statement,
    encoding: "utf8",
  });
  return output.split("\n").filter(Boolean);
}

export function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export type UploadFile = { name: string; mimeType: string; buffer: Buffer };

/**
 * A real one-page PDF with the given lines of text, built by hand so the
 * tests need no PDF library. Text must be plain ASCII.
 */
export function textPdf(lines: string[]): Buffer {
  const escape = (text: string) => text.replace(/[\\()]/g, (character) => `\\${character}`);
  const content = ["BT", "/F1 12 Tf", "16 TL", "72 720 Td", ...lines.map((line) => `(${escape(line)}) Tj T*`), "ET"].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf, "latin1");
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

/** Makes each file's content unique, so uploads never count as copies of each other. */
const nonce = () => `${Date.now()} ${Math.floor(Math.random() * 1e9)}`;

export const files = {
  pdf: (name = "Shipping guide.pdf"): UploadFile => ({
    name,
    mimeType: "application/pdf",
    buffer: textPdf([
      "Standard shipping takes 3 to 5 working days.",
      "Orders over 50 dollars ship free within the country.",
      "To change the address, send form SHP-20.",
      `Reference ${nonce()}`,
    ]),
  }),
  markdown: (name = "Returns policy.md"): UploadFile => ({
    name,
    mimeType: "text/markdown",
    buffer: Buffer.from(`# Returns\n\nUnworn items can be returned within 30 days for a full refund. (${nonce()})\n`),
  }),
  /** A PNG image saved with a .pdf name. */
  fakePdf: (name = "Logo.pdf"): UploadFile => ({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]),
  }),
};

/** Opens the Documents page of a workspace and waits for live updates to connect. */
export async function openDocuments(page: Page, slug: string): Promise<void> {
  await page.goto(`/app/${slug}/documents`);
  await expect(page.getByRole("heading", { name: /^Documents \(\d+\)$/ })).toBeVisible();
  await expect(page.getByTestId("live-indicator")).toHaveText(/^Live/, { timeout: 20_000 });
}

/** Adds files through the real button and file chooser, as a person would. */
export async function uploadThroughButton(page: Page, upload: UploadFile[]): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /Add documents/ }).click();
  await (await chooser).setFiles(upload);
}

export function documentRow(page: Page, name: string) {
  return page.getByTestId("document-row").filter({ has: page.getByText(name, { exact: true }) });
}

/** The logged-in user's access token, read from the Supabase login cookie. */
export async function accessToken(context: BrowserContext): Promise<string> {
  const cookies = await context.cookies();
  const parts = cookies
    .filter((cookie) => /^sb-.+-auth-token(\.\d+)?$/.test(cookie.name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const raw = parts.map((cookie) => cookie.value).join("");
  if (!raw) throw new Error("No Supabase login cookie found");
  const json = raw.startsWith("base64-") ? Buffer.from(raw.slice("base64-".length), "base64url").toString("utf8") : raw;
  const session = JSON.parse(json) as { access_token?: string };
  if (!session.access_token) throw new Error("The login cookie has no access token");
  return session.access_token;
}
