import { expect, test } from "@playwright/test";
import { documentRow, files, literal, openDocuments, sql, uploadThroughButton } from "./documents-helpers";
import { createWorkspace, signIn, uniqueEmail } from "./helpers";

// Sections and search: a Ready document shows its sections, can be indexed
// again, and its sections come back from the Search page with highlights
// and labeled scores. Each test makes its own users and workspaces.

test.describe.configure({ timeout: 120_000 });

async function search(page: import("@playwright/test").Page, slug: string, question: string) {
  await page.goto(`/app/${slug}/search`);
  await page.getByLabel("Question").fill(question);
  await page.getByRole("button", { name: "Search", exact: true }).click();
}

test("a Ready document shows its sections, re-indexes, and can be searched", async ({ page }) => {
  await signIn(page, uniqueEmail("search-owner"));
  const slug = await createWorkspace(page, "Search Supply Co");
  await openDocuments(page, slug);

  await uploadThroughButton(page, [files.pdf("Shipping guide.pdf")]);
  const row = documentRow(page, "Shipping guide.pdf");
  await expect(row.getByTestId("document-status")).toHaveText("Ready", { timeout: 30_000 });
  await expect(row.getByTestId("document-index")).toHaveText(/^ · \d+ sections? · indexed in /);
  await expect(page.getByText(/^\d+ of 2,000$/)).toBeVisible();

  await row.getByRole("button", { name: "Re-index Shipping guide.pdf" }).click();
  await expect
    .poll(
      () =>
        sql(`
          select count(*) from public.ingestion_jobs as j
          join public.documents as d on d.id = j.document_id
          join public.workspaces as w on w.id = d.workspace_id
          where w.slug = ${literal(slug)} and j.status = 'succeeded';
        `)[0],
      { timeout: 30_000 },
    )
    .toBe("2");
  await expect(row.getByTestId("document-status")).toHaveText("Ready", { timeout: 30_000 });

  // An everyday question is ranked by meaning alone.
  await search(page, slug, "How long does shipping take?");
  let result = page.getByTestId("search-result").first();
  await expect(result).toContainText("Shipping guide.pdf");
  await expect(result.getByTestId("search-snippet").locator("mark").first()).toBeVisible();
  await expect(result.getByTestId("search-scores")).toContainText(/Meaning match: \d\.\d\d/);
  await expect(result.getByTestId("search-scores")).toContainText("Keyword match: none");
  await expect(page.getByTestId("keywords-only")).toHaveCount(0);

  // A code in the question is also matched exactly.
  await search(page, slug, "Where do I send form SHP-20?");
  result = page.getByTestId("search-result").first();
  await expect(result).toContainText("Shipping guide.pdf");
  await expect(result.getByTestId("search-scores")).toContainText(/Meaning match: \d\.\d\d/);
  await expect(result.getByTestId("search-scores")).toContainText(/Keyword match: \d\.\d\d/);
});

test("leaving the Search page clears its results, so a deleted document doesn't linger", async ({ page }) => {
  await signIn(page, uniqueEmail("search-leaver"));
  const slug = await createWorkspace(page, "Tidy Search Co");
  await openDocuments(page, slug);
  await uploadThroughButton(page, [files.markdown("Returns policy.md")]);
  await expect(documentRow(page, "Returns policy.md").getByTestId("document-status")).toHaveText("Ready", {
    timeout: 30_000,
  });

  // Move between the pages with the tabs, as a person would. A full page load
  // would clear the results anyway.
  const question = "Can I get my money back?";
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await page.getByLabel("Question").fill(question);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByTestId("search-result").first()).toContainText("Returns policy.md");

  await page.getByRole("link", { name: "Documents", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete Returns policy.md" }).click();
  await expect(documentRow(page, "Returns policy.md")).toHaveCount(0);

  await page.getByRole("link", { name: "Search", exact: true }).click();
  await expect(page.getByLabel("Question")).toHaveValue(question);
  await expect(page.getByTestId("search-result")).toHaveCount(0);

  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No sections match.", { exact: false })).toBeVisible();
});

test("an agent can search but can't re-index", async ({ browser }) => {
  const owner = await browser.newPage();
  await signIn(owner, uniqueEmail("search-boss"));
  const slug = await createWorkspace(owner, "Agent Search Co");
  await openDocuments(owner, slug);
  await uploadThroughButton(owner, [files.markdown("Returns policy.md")]);
  await expect(documentRow(owner, "Returns policy.md").getByTestId("document-status")).toHaveText("Ready", {
    timeout: 30_000,
  });

  const agentEmail = uniqueEmail("search-agent");
  const agent = await browser.newPage();
  await signIn(agent, agentEmail);
  await expect(agent).toHaveURL(/\/app/);
  sql(`
    insert into public.workspace_members (workspace_id, user_id, role)
    select w.id, p.id, 'agent' from public.workspaces as w, public.profiles as p
    where w.slug = ${literal(slug)} and p.email = ${literal(agentEmail)};
  `);

  await openDocuments(agent, slug);
  await expect(agent.getByRole("button", { name: /Re-index/ })).toHaveCount(0);

  await search(agent, slug, "Can I get my money back?");
  await expect(agent.getByTestId("search-result").first()).toContainText("Returns policy.md");

  await owner.close();
  await agent.close();
});

test("search never returns another workspace's sections", async ({ browser }) => {
  const ownerA = await browser.newPage();
  await signIn(ownerA, uniqueEmail("search-tenant-a"));
  const slugA = await createWorkspace(ownerA, "Search Tenant A");
  await openDocuments(ownerA, slugA);
  await uploadThroughButton(ownerA, [files.markdown("Returns policy.md")]);
  await expect(documentRow(ownerA, "Returns policy.md").getByTestId("document-status")).toHaveText("Ready", {
    timeout: 30_000,
  });

  const ownerB = await browser.newPage();
  await signIn(ownerB, uniqueEmail("search-tenant-b"));
  const slugB = await createWorkspace(ownerB, "Search Tenant B");

  await search(ownerB, slugB, "Can I get a refund on unworn items?");
  await expect(ownerB.getByText("No sections match.", { exact: false })).toBeVisible();
  await expect(ownerB.getByTestId("search-result")).toHaveCount(0);

  // B can't open A's Search page either.
  await ownerB.goto(`/app/${slugA}/search`);
  await expect(ownerB.getByRole("heading", { name: "Search Tenant A" })).toHaveCount(0);
  await expect(ownerB.getByLabel("Question")).toHaveCount(0);

  await ownerA.close();
  await ownerB.close();
});
