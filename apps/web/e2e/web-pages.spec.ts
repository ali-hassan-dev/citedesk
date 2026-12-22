import { type Server, createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { documentRow, openDocuments } from "./documents-helpers";
import { createWorkspace, signIn, uniqueEmail } from "./helpers";

// Importing web pages. The tests serve their own help page. It sits on a
// private address, which the ingest service refuses, except for this one
// origin in development (INGEST_DEV_PAGE_ORIGIN in services/ingest/.env).

const ORIGIN = "http://127.0.0.1:4010";

test.describe.configure({ timeout: 120_000 });

let server: Server;
let days = 30;
let isDown = false;

test.beforeAll(async () => {
  server = createServer((request, response) => {
    if (isDown || request.url !== "/help/returns") {
      response.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html>
      <html><head><title>Returns policy (${days} days) | Acme Help</title></head><body>
      <nav><a href="/">Home</a> <a href="/pricing">Pricing plans</a></nav>
      <main><h1>Returns policy (${days} days)</h1>
      <p>Unworn items can be sent back within ${days} days for a full refund.</p></main>
      <footer>Acme Incorporated</footer></body></html>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(4010, "127.0.0.1", resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test("a web page is imported, searched, refreshed, and kept when a refresh fails", async ({ page }) => {
  await signIn(page, uniqueEmail("pages-owner"));
  const slug = await createWorkspace(page, "Web Page Co");
  await openDocuments(page, slug);
  const address = page.getByLabel("Import a web page");

  await address.fill(`${ORIGIN}/help/returns#top`);
  await page.getByRole("button", { name: "Import page" }).click();
  await expect(page.getByText("Page added. Fetching it now.")).toBeVisible();
  await expect(address).toHaveValue("");

  // The page's own title replaces its address, live.
  const first = documentRow(page, "Returns policy (30 days)");
  await expect(first.getByTestId("document-status")).toHaveText("Ready", { timeout: 30_000 });
  await expect(first).toContainText("Web page · Added");
  const source = first.getByTestId("document-source");
  await expect(source).toHaveAttribute("href", `${ORIGIN}/help/returns`);
  await expect(source).toHaveAttribute("rel", /noopener/);

  // The same page again, without the "#top", is not added twice.
  await address.fill(`${ORIGIN}/help/returns`);
  await page.getByRole("button", { name: "Import page" }).click();
  await expect(page.getByText("This page is already in your documents.", { exact: false })).toBeVisible();
  await expect(address).toHaveValue(`${ORIGIN}/help/returns`);

  // The site changes. Re-index picks it up, title included.
  days = 60;
  await first.getByRole("button", { name: /^Re-index/ }).click();
  const second = documentRow(page, "Returns policy (60 days)");
  await expect(second.getByTestId("document-status")).toHaveText("Ready", { timeout: 30_000 });

  // The page disappears. The last good version stays.
  isDown = true;
  await second.getByRole("button", { name: /^Re-index/ }).click();
  await expect(second.getByTestId("document-error")).toContainText("The last refresh failed, so your bot still uses", {
    timeout: 30_000,
  });
  await expect(second.getByTestId("document-error")).toContainText("The site says there is no page at this address.");
  await expect(second.getByTestId("document-status")).toHaveText("Ready");

  await page.goto(`/app/${slug}/search`);
  await page.getByLabel("Question").fill("Can I get a refund on unworn items?");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const result = page.getByTestId("search-result").first();
  await expect(result).toContainText("Returns policy (60 days)");
  await expect(result).toContainText("within 60 days");
  // Menus and footers are not part of what the bot reads.
  await expect(result).not.toContainText("Pricing plans");
  await expect(result).not.toContainText("Acme Incorporated");
});

test("private addresses and mistakes are refused with a reason", async ({ page }) => {
  await signIn(page, uniqueEmail("pages-blocked"));
  const slug = await createWorkspace(page, "Blocked Page Co");
  await openDocuments(page, slug);
  const address = page.getByLabel("Import a web page");

  await address.fill("file:///etc/passwd");
  await page.getByRole("button", { name: "Import page" }).click();
  await expect(page.getByText("Only web pages can be imported: http:// or https://.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Documents (0)" })).toBeVisible();

  // The address cloud servers use for their own secrets.
  await address.fill("http://169.254.169.254/latest/meta-data/");
  await page.getByRole("button", { name: "Import page" }).click();
  // Typing the next address while this one is being sent doesn't lose it.
  await address.fill("https://example.com/next");
  const row = documentRow(page, "169.254.169.254/latest/meta-data");
  await expect(row.getByTestId("document-status")).toHaveText("Failed", { timeout: 30_000 });
  await expect(row.getByTestId("document-error")).toHaveText(
    "This address can't be imported. Use a public web page on a standard port (80 or 443).",
  );
  await expect(row.getByRole("button", { name: /^Retry/ })).toBeVisible();
  await expect(address).toHaveValue("https://example.com/next");
});
