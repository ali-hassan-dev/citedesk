import { type Page, expect, test } from "@playwright/test";
import { documentRow, files, literal, openDocuments, sql, uploadThroughButton } from "./documents-helpers";
import { createWorkspace, signIn, uniqueEmail } from "./helpers";

// The Playground, with a made-up model (fake-model.mjs) behind the app's real
// code: sources, follow-up questions, refusals, the backup model, a closed
// tab, and what stays after a document is deleted.

test.describe.configure({ timeout: 120_000 });

async function openPlayground(page: Page, name: string): Promise<string> {
  await signIn(page, uniqueEmail("chat"));
  const slug = await createWorkspace(page, name);
  await openDocuments(page, slug);
  await uploadThroughButton(page, [files.pdf("Shipping guide.pdf"), files.markdown("Returns policy.md")]);
  for (const document of ["Shipping guide.pdf", "Returns policy.md"]) {
    await expect(documentRow(page, document).getByTestId("document-status")).toHaveText("Ready", { timeout: 40_000 });
  }
  await page.getByRole("link", { name: "Playground", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Try your bot" })).toBeVisible();
  return slug;
}

async function ask(page: Page, question: string) {
  await page.getByLabel("Question").fill(question);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByTestId("question").last()).toHaveText(question);
  const answer = page.getByTestId("answer").last();
  // The details arrive once the answer is saved.
  await expect(page.getByTestId("answer")).toHaveCount(await page.getByTestId("question").count(), { timeout: 30_000 });
  await expect(answer.getByTestId("details")).toBeVisible({ timeout: 30_000 });
  return answer;
}

/** The chats a person can see. Next.js keeps pages you left in the document, hidden. */
const chatList = (page: Page) => page.getByTestId("chat-list-item").filter({ visible: true });

/** One line per answer in a workspace: status|reason|model|neurons. */
const savedAnswers = (slug: string) =>
  sql(`
    select m.status, m.reason, m.model, m.neurons from public.messages as m
    join public.workspaces as w on w.id = m.workspace_id
    where w.slug = ${literal(slug)} and m.role = 'assistant' order by m.position;
  `);

test("answers with sources, follows up, refuses, and forgets deleted documents", async ({ page }) => {
  const slug = await openPlayground(page, "Citation Supply Co");

  let answer = await ask(page, "How long does shipping take?");
  await expect(answer.getByTestId("answer-text")).toHaveText(
    /^Standard shipping takes 3 to 5 working days\. *1 *Orders over 50 dollars ship free\. *1$/,
  );
  // The model also named section 99, which doesn't exist.
  await expect(answer.getByTestId("source")).toHaveCount(1);
  await expect(answer.getByTestId("source")).toContainText("Shipping guide.pdf");
  await expect(answer.getByTestId("source")).toContainText("Page 1");

  await answer.getByTestId("citation").first().click();
  await expect(answer.getByTestId("source-panel")).toContainText("To change the address, send form SHP-20.");
  await answer.getByRole("button", { name: "Close the source" }).click();
  await expect(answer.getByTestId("source-panel")).toHaveCount(0);

  answer = await ask(page, "What about returns?");
  await expect(answer.getByTestId("searched-for")).toHaveText("Searched for: Can I return unworn items?");
  await expect(answer.getByTestId("source")).toContainText("Returns policy.md");

  answer = await ask(page, "Do you sell gift cards?");
  await expect(answer.getByTestId("refusal")).toContainText("I'm not sure.");
  await expect(answer.getByTestId("source")).toHaveCount(0);

  const saved = savedAnswers(slug);
  expect(saved).toHaveLength(3);
  expect(saved[0]).toMatch(/^answered\|\|@cf\/google\/gemma-4-26b-a4b-it\|\d/);
  expect(saved[2]).toMatch(/^refused\|(not_covered|low_score)\|/);

  // The chat is in the list, and looks the same after a reload.
  await chatList(page).getByRole("link", { name: "How long does shipping take?" }).click();
  await expect(page).toHaveURL(/\/playground\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("answer")).toHaveCount(3);
  await expect(page.getByTestId("searched-for")).toHaveText("Searched for: Can I return unworn items?");
  await expect(page.getByTestId("refusal")).toContainText("I'm not sure.");

  // After its document is deleted, the source keeps its name but not its text.
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete Shipping guide.pdf" }).click();
  await expect(documentRow(page, "Shipping guide.pdf")).toHaveCount(0);
  await page.goBack();
  answer = page.getByTestId("answer").first();
  await answer.getByTestId("source").click();
  await expect(answer.getByTestId("source-panel")).toContainText("Shipping guide.pdf");
  await expect(answer.getByTestId("source-panel")).toContainText("This document was changed or deleted");
  const leftovers = sql(`
    select count(*) from public.messages as m join public.workspaces as w on w.id = m.workspace_id
    where w.slug = ${literal(slug)} and (m.sources::text like '%SHP-20%' or m.content like '%SHP-20%');
  `);
  expect(leftovers).toEqual(["0"]);

  await page.getByRole("button", { name: 'Delete the chat "How long does shipping take?"' }).click();
  await expect(chatList(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/app/${slug}/playground$`));
  expect(savedAnswers(slug)).toEqual([]);
});

test("switches to the backup model, never renders a model's links or images, and starts fresh", async ({ page }) => {
  const slug = await openPlayground(page, "Backup Supply Co");

  let answer = await ask(page, "Is shipping by the retired carrier possible?");
  await expect(answer.getByTestId("answer-text")).toContainText("Standard shipping takes 3 to 5 working days.");
  await expect(answer.getByTestId("details")).toContainText("Mistral Small 3.1");
  expect(savedAnswers(slug)[0]).toMatch(/^answered\|\|@cf\/mistralai\/mistral-small-3\.1-24b-instruct\|/);

  answer = await ask(page, "Is there a picture of the shipping map?");
  await expect(answer.getByTestId("answer-text")).toContainText("![map](https://evil.example.test/x.png)");
  await expect(answer.locator("img, a")).toHaveCount(0);

  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.getByTestId("question")).toHaveCount(0);

  // Leaving and coming back also starts a new chat instead of the old one.
  await ask(page, "How long does shipping take?");
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Search your documents" })).toBeVisible();
  await page.getByRole("link", { name: "Playground", exact: true }).click();
  await expect(chatList(page)).toHaveCount(2);
  await expect(page.getByTestId("question")).toHaveCount(0);
});

test("a question typed before the page's scripts have loaded is kept", async ({ page }) => {
  await signIn(page, uniqueEmail("early"));
  const slug = await createWorkspace(page, "Slow Line Co");
  let load = () => {};
  const loaded = new Promise<void>((resolve) => (load = resolve));
  await page.route("**/_next/static/**/*.js*", async (route) => {
    await loaded;
    await route.continue();
  });
  await page.goto(`/app/${slug}/playground`, { waitUntil: "commit" });
  await page.getByLabel("Question").fill("How long does shipping take?");
  await expect(page.getByRole("button", { name: "Ask", exact: true })).toBeDisabled();
  load();
  await expect(page.getByRole("button", { name: "Ask", exact: true })).toBeEnabled();
  await expect(page.getByLabel("Question")).toHaveValue("How long does shipping take?");
});

test("an answer is saved and counted when the tab is closed half-way", async ({ page }) => {
  const slug = await openPlayground(page, "Closed Tab Co");
  await page.getByLabel("Question").fill("Tell me slowly: how long does shipping take?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByTestId("step")).toHaveText(/^Reading \d sections?\.\.\.$/, { timeout: 30_000 });
  expect(savedAnswers(slug)).toEqual(["pending|||"]);
  await page.close();
  await expect.poll(() => savedAnswers(slug)[0], { timeout: 30_000 }).toMatch(/^answered\|\|@cf\/google\/gemma-4-26b-a4b-it\|\d/);
});

test.describe("in Karachi", () => {
  test.use({ timezoneId: "Asia/Karachi" });

  test("someone who used their share for today is told when they can ask again, in their own time", async ({ page }) => {
    const email = uniqueEmail("share");
    await signIn(page, email);
    const slug = await createWorkspace(page, "Busy Day Co");
    // Used in another workspace, because the share is for all of them together.
    sql(`
      insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons, finished_at)
      select gen_random_uuid(), u.id, 'members', gen_random_uuid(), (now() at time zone 'utc')::date, 950, now()
      from auth.users as u where u.email = ${literal(email)};
    `);
    await page.goto(`/app/${slug}/playground`);
    await page.getByLabel("Question").fill("How long does shipping take?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    // 00:00 UTC is 5 in the morning in Karachi.
    await expect(page.getByRole("alert").filter({ hasText: "share" })).toHaveText(
      /^You have used your share of today's free AI allowance\. You can ask again (today|tomorrow) at 5:00\sAM, your time\.$/,
    );
    expect(savedAnswers(slug)).toEqual([]);
  });
});

test("the chat route refuses people who are not signed in, and bad requests", async ({ request }) => {
  const question = { workspaceId: "00000000-0000-4000-8000-000000000000", conversationId: null, question: "Hello?" };
  expect((await request.post("/api/chat", { data: question })).status()).toBe(403);
  expect((await request.post("/api/chat", { data: { ...question, question: "x".repeat(501) } })).status()).toBe(400);
  expect((await request.post("/api/chat", { data: { messages: [] } })).status()).toBe(400);
});
