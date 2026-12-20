import { createClient } from "@supabase/supabase-js";
import { expect, test } from "@playwright/test";
import {
  accessToken,
  documentRow,
  files,
  literal,
  openDocuments,
  sql,
  uploadThroughButton,
} from "./documents-helpers";
import { createWorkspace, signIn, uniqueEmail } from "./helpers";

// Uploading documents and watching their status change live. Each test signs
// in fresh users and makes its own workspace, so tests never share data.

test.describe.configure({ timeout: 90_000 });

test("an upload reaches Ready live, without reloading the page", async ({ page }) => {
  await signIn(page, uniqueEmail("docs-owner"));
  const slug = await createWorkspace(page, "Live Status Co");
  await openDocuments(page, slug);

  await uploadThroughButton(page, [files.pdf("Shipping guide.pdf"), files.markdown("Returns policy.md")]);

  await expect(page.getByText("Added Shipping guide.pdf. Indexing it now.")).toBeVisible();
  for (const name of ["Shipping guide.pdf", "Returns policy.md"]) {
    await expect(documentRow(page, name).getByTestId("document-status")).toHaveText("Ready", { timeout: 30_000 });
  }
  // Still the same page load: the statuses arrived without a reload.
  expect(await page.evaluate(() => performance.getEntriesByType("navigation").length)).toBe(1);
  await expect(page.getByRole("heading", { name: "Documents (2)" })).toBeVisible();
  await expect(page.getByText("2 of 25")).toBeVisible();
});

test("a fake PDF shows Failed with its reason", async ({ page }) => {
  await signIn(page, uniqueEmail("docs-fake"));
  const slug = await createWorkspace(page, "Fake File Co");
  await openDocuments(page, slug);

  await uploadThroughButton(page, [files.fakePdf("Logo.pdf")]);

  const row = documentRow(page, "Logo.pdf");
  await expect(row.getByTestId("document-status")).toHaveText("Failed", { timeout: 30_000 });
  await expect(row.getByTestId("document-error")).toHaveText(
    "This isn't a real PDF, Markdown or text file. Check the file and upload it again.",
  );
  // The file itself is wrong, so retrying would fail the same way.
  await expect(row.getByRole("button", { name: /Retry/ })).toHaveCount(0);
});

test("several files at once each reach their status live, and a duplicate names its original", async ({ page }) => {
  await signIn(page, uniqueEmail("docs-batch"));
  const slug = await createWorkspace(page, "Batch Upload Co");
  await openDocuments(page, slug);

  const original = files.markdown("Returns policy.md");
  await uploadThroughButton(page, [original]);
  await expect(documentRow(page, "Returns policy.md").getByTestId("document-status")).toHaveText("Ready", {
    timeout: 30_000,
  });

  // The copy goes last, so it is checked after the rest of the batch.
  await uploadThroughButton(page, [
    files.pdf("Gift cards.pdf"),
    files.fakePdf("Old banner.pdf"),
    { ...original, name: "Returns policy (copy).md" },
  ]);

  const copy = documentRow(page, "Returns policy (copy).md");
  await expect(copy.getByTestId("document-status")).toHaveText("Failed", { timeout: 30_000 });
  await expect(copy.getByTestId("document-error")).toHaveText('This is the same file as "Returns policy.md".');
  await expect(documentRow(page, "Gift cards.pdf").getByTestId("document-status")).toHaveText("Ready", {
    timeout: 30_000,
  });
  await expect(documentRow(page, "Old banner.pdf").getByTestId("document-status")).toHaveText("Failed", {
    timeout: 30_000,
  });
  await expect(page.getByRole("heading", { name: "Documents (4)" })).toBeVisible();
});

test("files the browser refuses never start uploading", async ({ page }) => {
  await signIn(page, uniqueEmail("docs-refuse"));
  const slug = await createWorkspace(page, "Refused File Co");
  await openDocuments(page, slug);

  await uploadThroughButton(page, [{ name: "photo.png", mimeType: "image/png", buffer: Buffer.from("not a doc") }]);

  await expect(page.getByRole("alert").filter({ hasText: "photo.png" })).toContainText(
    "photo.png: only PDF, Markdown (.md) and text (.txt) files",
  );
  await expect(page.getByRole("heading", { name: "Documents (0)" })).toBeVisible();
});

test("Retry processes a document again after a processing failure", async ({ page }) => {
  await signIn(page, uniqueEmail("docs-retry"));
  const slug = await createWorkspace(page, "Retry Co");
  await openDocuments(page, slug);
  await uploadThroughButton(page, [files.pdf("Warranty.pdf")]);
  const row = documentRow(page, "Warranty.pdf");
  await expect(row.getByTestId("document-status")).toHaveText("Ready", { timeout: 30_000 });

  // Three temporary failures in a row take minutes of back-off to happen for
  // real, so set the end state directly. The page hears about it live.
  sql(`
    update public.documents as d set status = 'failed', error_code = 'processing_failed'
    from public.workspaces as w
    where w.id = d.workspace_id and w.slug = ${literal(slug)} and d.name = 'Warranty.pdf';
  `);
  await expect(row.getByTestId("document-status")).toHaveText("Failed");
  await expect(page.getByTestId("status-announcement")).toContainText("Warranty.pdf: Failed.");

  await row.getByRole("button", { name: "Retry Warranty.pdf" }).click();
  await expect(row.getByTestId("document-status")).toHaveText("Ready", { timeout: 30_000 });
});

test("deleting a document removes it and queues its file for cleanup", async ({ page }) => {
  await signIn(page, uniqueEmail("docs-delete"));
  const slug = await createWorkspace(page, "Delete Co");
  await openDocuments(page, slug);
  await uploadThroughButton(page, [files.markdown("Old FAQ.md")]);
  const row = documentRow(page, "Old FAQ.md");
  await expect(row.getByTestId("document-status")).toHaveText("Ready", { timeout: 30_000 });

  const [storagePath] = sql(`
    select d.storage_path from public.documents as d
    join public.workspaces as w on w.id = d.workspace_id
    where w.slug = ${literal(slug)} and d.name = 'Old FAQ.md';
  `);

  page.once("dialog", (dialog) => void dialog.accept());
  await row.getByRole("button", { name: "Delete Old FAQ.md" }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Documents (0)" })).toBeVisible();

  // The sweep may already have removed the file; otherwise it is waiting in the outbox.
  const [waiting] = sql(`
    select count(*) from private.storage_cleanup where object_path = ${literal(storagePath!)};
  `);
  const [stored] = sql(`select count(*) from storage.objects where name = ${literal(storagePath!)};`);
  const queuedForCleanup = Number(waiting) === 1;
  const alreadyRemoved = Number(waiting) === 0 && Number(stored) === 0;
  expect(queuedForCleanup || alreadyRemoved).toBe(true);
});

test("an agent can see documents but has no upload, retry or delete buttons", async ({ browser }) => {
  const owner = await browser.newPage();
  await signIn(owner, uniqueEmail("docs-boss"));
  const slug = await createWorkspace(owner, "Agent View Co");
  await openDocuments(owner, slug);
  await uploadThroughButton(owner, [files.pdf("Sizing chart.pdf")]);
  await expect(documentRow(owner, "Sizing chart.pdf").getByTestId("document-status")).toHaveText("Ready", {
    timeout: 30_000,
  });

  const agentEmail = uniqueEmail("docs-agent");
  const agent = await browser.newPage();
  await signIn(agent, agentEmail);
  await expect(agent).toHaveURL(/\/app/);
  // Joining through an invite is covered by invites.spec.ts; here we only need the role.
  sql(`
    insert into public.workspace_members (workspace_id, user_id, role)
    select w.id, p.id, 'agent' from public.workspaces as w, public.profiles as p
    where w.slug = ${literal(slug)} and p.email = ${literal(agentEmail)};
  `);

  await openDocuments(agent, slug);
  await expect(documentRow(agent, "Sizing chart.pdf").getByTestId("document-status")).toHaveText("Ready");
  await expect(agent.getByRole("button", { name: /Add documents/ })).toHaveCount(0);
  await expect(agent.getByRole("button", { name: /Delete|Retry|Re-index/ })).toHaveCount(0);
  await expect(agent.getByText("Owners and admins add and remove documents.")).toBeVisible();

  await owner.close();
  await agent.close();
});

test("workspace B never sees workspace A's documents or their live updates", async ({ browser }) => {
  const ownerA = await browser.newPage();
  await signIn(ownerA, uniqueEmail("tenant-a"));
  const slugA = await createWorkspace(ownerA, "Tenant A Supplies");
  await openDocuments(ownerA, slugA);

  const ownerB = await browser.newPage();
  await signIn(ownerB, uniqueEmail("tenant-b"));
  const slugB = await createWorkspace(ownerB, "Tenant B Supplies");
  await openDocuments(ownerB, slugB);

  // B tries to listen to A's private topic directly, with B's own login.
  const [workspaceA] = sql(`select id from public.workspaces where slug = ${literal(slugA)};`);
  expect(workspaceA).toBeDefined();
  const topicA = `workspace:${workspaceA}:documents`;
  const listen = async (token: string) => {
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await client.realtime.setAuth(token);
    const received: unknown[] = [];
    const status = await new Promise<string>((resolve) => {
      client
        .channel(topicA, { config: { private: true } })
        .on("broadcast", { event: "*" }, (message) => received.push(message))
        .subscribe((state) => {
          if (state !== "CLOSED") resolve(state);
        });
      setTimeout(() => resolve("TIMED_OUT"), 15_000);
    });
    return { client, status, received };
  };
  const intruder = await listen(await accessToken(ownerB.context()));
  const member = await listen(await accessToken(ownerA.context()));
  expect(intruder.status).not.toBe("SUBSCRIBED");
  expect(member.status).toBe("SUBSCRIBED");

  await uploadThroughButton(ownerA, [files.pdf("Tenant A secrets.pdf")]);
  await expect(documentRow(ownerA, "Tenant A secrets.pdf").getByTestId("document-status")).toHaveText("Ready", {
    timeout: 30_000,
  });

  await expect.poll(() => member.received.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(intruder.received).toHaveLength(0);
  await expect(ownerB.getByRole("heading", { name: "Documents (0)" })).toBeVisible();
  await expect(ownerB.getByText("Tenant A secrets.pdf")).toHaveCount(0);
  await expect(ownerB.getByTestId("status-announcement")).toHaveText("");

  // B can't open A's documents page either.
  await ownerB.goto(`/app/${slugA}/documents`);
  await expect(ownerB.getByText("Tenant A secrets.pdf")).toHaveCount(0);

  await Promise.all([intruder.client.removeAllChannels(), member.client.removeAllChannels()]);
  await ownerA.close();
  await ownerB.close();
});
