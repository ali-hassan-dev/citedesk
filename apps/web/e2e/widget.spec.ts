import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { readableOn } from "../src/lib/widget/color";
import { documentRow, literal, openDocuments, sql } from "./documents-helpers";
import { signIn } from "./helpers";
import {
  APP,
  type Business,
  LISTED,
  OTHER,
  SHOP,
  STARTER,
  askInChat,
  bubble,
  chatFrame,
  closePages,
  createBusiness,
  newDay,
  openChat,
  openPage,
  openShop,
  workspaceId,
} from "./shop";

// The chat on somebody else's website. The first test is the whole way from
// the Widget page to a visitor's chat, and also runs in Safari's engine.
// The others use the business that it set up.

test.describe.configure({ mode: "serial", timeout: 60_000 });

let business: Business;
let shop: ChildProcess;

test.afterAll(() => {
  shop?.kill();
  closePages();
});
test.beforeEach(newDay);

const SCRIPT = (key = business.key) => `<script src="${APP}/widget.js" data-key="${key}" async></script>`;

/** One line per answer to a visitor: status|reason|site|signed-in person. */
const visitorAnswers = () =>
  sql(`
    select m.status, m.reason, c.site, c.created_by from public.messages as m
    join public.conversations as c on c.id = m.conversation_id
    where c.workspace_id = ${workspaceId(business.slug)} and c.channel = 'widget' and m.role = 'assistant' and m.model is not null
    order by m.created_at;
  `);

test("an owner sets the widget up, and a visitor's chat follows them through the shop @webkit", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const created = await createBusiness(page, "Larch Test Shop");
  await page.getByRole("link", { name: "Widget", exact: true }).click();
  await page.getByRole("button", { name: "Set up the widget" }).click();
  await expect(page.getByLabel("Name")).toHaveValue("Larch Test Shop");

  // It can't be switched on without a website, or without the tick.
  await page.getByLabel("The widget is on").check();
  await expect(page.getByTestId("public-documents")).toContainText("Returns policy.md");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Add the address of your website before you switch the widget on.")).toBeVisible();
  await page.getByLabel("Your websites").fill(`${SHOP}/any/page\n${LISTED}\nwww.larch.test`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Tick the box that says visitors will be able to read parts of your documents.")).toBeVisible();
  await page.getByLabel("Visitors will be able to read parts of these documents.").check();
  await page.getByLabel("Name").fill("Larch helper");
  await page.getByLabel("Greeting").fill("Hello! Ask me about shipping.");
  await page.getByLabel("Colour").fill("#fde047");
  await expect(page.getByTestId("color-warning")).toContainText("hard to see");
  await page.getByLabel("Colour").fill("#0f766e");
  await expect(page.getByTestId("color-warning")).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved. The widget is on.")).toBeVisible();

  await page.getByLabel("Starter question 1").fill(STARTER);
  await page.getByRole("button", { name: "Save questions" }).click();
  await page.getByRole("button", { name: "Get the answer" }).click();
  await expect(page.getByTestId("starter-answer")).toContainText("Unworn items can be returned within 30 days", { timeout: 30_000 });

  const line = await page.getByLabel("Line of code").inputValue();
  expect(line).toMatch(/^<script src="http:\/\/localhost:3000\/widget\.js" data-key="wk_[0-9a-f]{32}" async><\/script>$/);
  business = { ...created, key: /wk_[0-9a-f]{32}/.exec(line)![0] };
  expect(sql(`select sites from public.widgets where public_key = ${literal(business.key)};`)).toEqual([
    `{${SHOP},${LISTED},https://www.larch.test}`,
  ]);
  shop = await openShop(business.key);

  // A visitor, in a browser that never signed in.
  const visitor = await (await browser.newContext()).newPage();
  const toUs: string[] = [];
  visitor.on("request", (request) => {
    if (request.url().startsWith(APP)) toUs.push(new URL(request.url()).pathname);
  });
  await visitor.goto(SHOP);
  await expect(bubble(visitor)).toHaveAccessibleName("Open the chat with Larch helper");
  // Nothing of the chat is loaded before somebody wants it.
  expect(toUs).toEqual(["/widget.js", `/api/widget/look/${business.key}`]);

  let chat = await openChat(visitor);
  await expect(chat.getByRole("heading", { name: "Larch helper" })).toBeVisible();
  await expect(chat.getByText("Hello! Ask me about shipping.")).toBeVisible();
  await expect(chat.getByText("Please don't share personal details. Chats are kept for 30 days.")).toBeVisible();
  // The cursor is in the text field, so somebody can just type. (Not
  // toBeFocused(): that also asks for the front window, and two are open.)
  const field = chat.getByLabel("Your question");
  await expect.poll(() => field.evaluate((input) => input === document.activeElement)).toBe(true);
  await visitor.keyboard.type("Hello");
  await expect(field).toHaveValue("Hello");
  await field.clear();

  // The starter question has its saved answer at once, without our server.
  toUs.length = 0;
  await chat.getByTestId("starter").click();
  await expect(chat.getByTestId("answer-text")).toContainText("Unworn items can be returned within 30 days");
  expect(toUs).toEqual([]);
  await chat.getByTestId("citation").first().click();
  await expect(chat.getByTestId("source-panel")).toContainText("Unworn items can be returned within 30 days for a full refund.");

  let answer = await askInChat(chat, "How long does shipping take?");
  await expect(answer.getByTestId("answer-text")).toContainText("Standard shipping takes 3 to 5 working days.");
  await expect(answer.getByTestId("source")).toContainText("Shipping guide.pdf");
  await answer.getByTestId("source").click();
  await expect(answer.getByTestId("source-panel")).toContainText("Standard shipping takes 3 to 5 working days.");
  await expect(answer.getByTestId("source-panel")).toBeInViewport({ ratio: 1 });
  // What it cost and which model answered is for the owner, not for visitors.
  await expect(answer.getByTestId("details")).toHaveCount(0);

  // The next page of the shop: the chat is open, with everything in it.
  await visitor.getByRole("link", { name: "Delivery and returns" }).click();
  await expect(visitor.getByRole("heading", { level: 1 })).toHaveText("Delivery and returns");
  chat = chatFrame(visitor);
  await expect(chat.getByTestId("answer")).toHaveCount(2, { timeout: 20_000 });
  await expect(chat.getByTestId("question")).toHaveText([STARTER, "How long does shipping take?"]);

  // A click on a link in the middle of an answer doesn't lose it.
  await chat.getByLabel("Your question").fill("Tell me slowly: how long does shipping take?");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByTestId("step")).toHaveText(/^Reading/, { timeout: 30_000 });
  await visitor.getByRole("link", { name: "Ridgeback 2" }).click();
  await expect(visitor.getByRole("heading", { level: 1 })).toHaveText("Ridgeback 2");
  chat = chatFrame(visitor);
  await expect(chat.getByTestId("answer")).toHaveCount(3, { timeout: 40_000 });
  await expect(chat.getByTestId("answer").last()).toContainText("Standard shipping takes 3 to 5 working days.");

  answer = await askInChat(chat, "Do you sell gift cards?");
  await expect(answer.getByTestId("refusal")).toContainText("I'm not sure.");
  await expect(answer.getByTestId("details")).toHaveCount(0);

  // Escape closes it, and the bubble has the focus again: Enter opens it.
  await chat.getByLabel("Your question").press("Escape");
  await expect(visitor.locator("citedesk-widget iframe")).toBeHidden();
  await expect(bubble(visitor)).toHaveAttribute("aria-expanded", "false");
  await visitor.keyboard.press("Enter");
  await expect(visitor.locator("citedesk-widget iframe")).toBeVisible();
  await expect(bubble(visitor)).toHaveAttribute("aria-expanded", "true");
  await visitor.keyboard.press("Escape");
  await expect(visitor.locator("citedesk-widget iframe")).toBeHidden();
  await visitor.reload();
  await expect(bubble(visitor)).toBeVisible();
  await expect(visitor.locator("citedesk-widget iframe")).toHaveCount(0);

  expect(visitorAnswers()).toEqual(Array(3).fill(`answered||${SHOP}|`).with(2, `refused|not_covered|${SHOP}|`));
  await page.reload();
  await expect(page.getByTestId("usage")).toContainText("3 questions from visitors.");
  await visitor.context().close();
});

test("other websites can't use the chat, listen to it or steer it", async ({ page, request }) => {
  await openPage(page, `${OTHER}/script`, SCRIPT());
  await bubble(page).click();
  await expect(chatFrame(page).getByTestId("problem")).toHaveText("This chat isn't set up for this website.");

  // The chat window in a frame of theirs, told that it belongs to the shop.
  await openPage(page, `${OTHER}/frame`, `<iframe src="${APP}/widget#${encodeURIComponent(SHOP)}"></iframe>`);
  const frame = page.frameLocator("iframe");
  await expect(frame.getByText("Connecting...")).toBeVisible();
  await page.evaluate((home) => {
    const session = { key: "x", pass: "x", name: "Stolen", greeting: "Hi", color: "#000000", starters: [], closedUntil: null };
    document.querySelector("iframe")!.contentWindow!.postMessage({ type: "citedesk:session", session }, home);
  }, APP);
  await page.waitForTimeout(500);
  await expect(frame.getByText("Connecting...")).toBeVisible();

  // A page without an address of its own could be anybody's.
  const sandboxed = `<iframe sandbox="allow-scripts" srcdoc="${SCRIPT().replaceAll('"', "&quot;")}<p>framed</p>"></iframe>`;
  await openPage(page, `${LISTED}/sandboxed`, sandboxed);
  await expect(page.frameLocator("iframe").getByText("framed")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.frameLocator("iframe").locator("citedesk-widget")).toHaveCount(0);
  for (const headers of [{ origin: "null" }, {}, { origin: "https://larch.test" }] as Record<string, string>[]) {
    const refused = await request.post(`${APP}/api/widget/pass`, { headers, data: { key: business.key } });
    expect(refused.status()).toBe(403);
  }

  // The shop's own page can't pretend to be the chat window either.
  await page.goto(SHOP);
  await openChat(page);
  await page.evaluate(() => window.postMessage({ type: "citedesk:close" }, "*"));
  await page.waitForTimeout(300);
  await expect(page.locator("citedesk-widget iframe")).toBeVisible();
});

test("the widget never looks at a dashboard login", async ({ page }) => {
  await signIn(page, business.email);
  const cookies: (string | undefined)[] = [];
  page.on("request", async (sent) => {
    if (sent.url().includes("/api/widget/")) cookies.push((await sent.allHeaders()).cookie);
  });
  await page.goto(SHOP);
  await askInChat(await openChat(page), "How long does shipping take?");
  expect(cookies.length).toBeGreaterThanOrEqual(3);
  expect(cookies.filter(Boolean)).toEqual([]);
  // Saved as a visitor's chat, although the browser is signed in as the owner.
  expect(visitorAnswers().at(-1)).toBe(`answered||${SHOP}|`);

  // Being signed in doesn't help without a pass.
  const refused = await page.request.post(`${APP}/api/widget/chat`, {
    data: { conversationId: null, secret: "s".repeat(43), starters: [], question: "How long does shipping take?" },
  });
  expect(refused.status()).toBe(401);
});

test("a chat and its sources belong to whoever has its secret", async ({ request }) => {
  const session = await request.post(`${APP}/api/widget/pass`, { headers: { origin: SHOP }, data: { key: business.key } });
  const { pass } = (await session.json()) as { pass: string };
  const call = (path: string, data: object) =>
    request.post(`${APP}/api/widget/${path}`, { headers: { authorization: `Bearer ${pass}` }, data });
  const [secret, wrong] = ["a".repeat(43), "b".repeat(43)];

  const asked = await call("chat", { conversationId: null, secret, starters: [], question: "How long does shipping take?" });
  const conversationId = /"data-conversation","data":\{"id":"([0-9a-f-]{36})"/.exec(await asked.text())![1]!;

  const own = await call("history", { conversationId, secret });
  expect(own.status()).toBe(200);
  const { messages } = (await own.json()) as { messages: { parts: { type: string; data?: { sources: { sectionId: number }[] } }[] }[] };
  const cited = messages[1]!.parts.find((part) => part.type === "data-sources")!.data!.sources[0]!.sectionId;

  expect((await call("history", { conversationId, secret: wrong })).status()).toBe(404);
  const follow = await call("chat", { conversationId, secret: wrong, starters: [], question: "And then?" });
  expect(follow.status()).toBe(404);

  const read = (sectionId: number, key = secret) => call("source", { chat: { conversationId, secret: key }, sectionId });
  expect(await (await read(cited)).text()).toContain("Standard shipping takes 3 to 5 working days.");
  expect((await read(cited, wrong)).status()).toBe(404);
  // Section ids are simple numbers. Guessing one gets a stranger nothing,
  // also when it is a section of the same business.
  const uncited = sql(`
    select c.id from public.document_chunks as c
    where c.workspace_id = ${workspaceId(business.slug)} and c.content like '%full refund%' limit 1;
  `).map(Number);
  expect(uncited).toHaveLength(1);
  sql(`update public.widget_starters set answer = null, sources = '[]', answered_at = null where workspace_id = ${workspaceId(business.slug)};`);
  const guessed = await read(uncited[0]!);
  expect(guessed.status()).toBe(404);
  expect(await guessed.text()).not.toContain("refund");
});

test("only the chat window may load in a frame, and only it skips the sign-in check", async ({ page, request }) => {
  const frameRule = async (path: string) =>
    (await request.get(`${APP}${path}`, { maxRedirects: 0 })).headers()["x-frame-options"];
  expect(await frameRule("/widget")).toBeUndefined();
  for (const path of ["/", "/login", "/app", `/app/${business.slug}`, `/app/${business.slug}/widget`]) {
    expect(await frameRule(path), path).toBe("DENY");
  }
  await openPage(page, `${LISTED}/login`, `<iframe src="${APP}/login"></iframe>`);
  await page.waitForTimeout(1000);
  await expect(page.frameLocator("iframe").getByLabel("Email")).toHaveCount(0);

  await page.goto(`${APP}/widget`);
  await expect(page.getByText("This is the chat window of a CiteDesk widget.")).toBeVisible();
  await page.goto(`${APP}/app/${business.slug}/widget`);
  await expect(page).toHaveURL(/\/login\?/);
});

test.describe("in Karachi", () => {
  test.use({ timezoneId: "Asia/Karachi" });

  test("a visitor is told about the limits, and starter questions work without any allowance", async ({ page, browser }) => {
    const id = workspaceId(business.slug);
    sql(`
      update public.widget_starters set answer = 'You have 30 days. [1]', answered_at = now(),
        sources = '[{"number":1,"section_id":1,"document_id":"${business.slug}","document_name":"Returns policy.md","heading":"Returns","page_start":null,"page_end":null}]'
      where workspace_id = ${id};
    `);
    await page.goto(SHOP);
    let chat = await openChat(page);
    await askInChat(chat, "How long does shipping take?");

    // Nine more by the same visitor within the hour.
    sql(`
      insert into private.chat_events (message_id, asker, share, workspace_id, day, neurons, finished_at)
      select gen_random_uuid(), e.asker, e.share, e.workspace_id, e.day, 0, now()
      from private.chat_events as e, generate_series(1, 9);
    `);
    await chat.getByLabel("Your question").fill("And stoves?");
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.getByTestId("problem")).toHaveText("You can ask 10 questions an hour. Try again later.");
    await expect(chat.getByLabel("Your question")).toBeEnabled();

    // All other widgets together have used their 1,000 neurons.
    sql("delete from private.chat_events; update private.chat_usage_days set neurons = 1000 where share = 'widgets';");
    await chat.getByLabel("Your question").fill("How long does shipping take?");
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.getByTestId("closed")).toHaveText(
      /^The assistant has answered all it can for today\. You can ask again (today|tomorrow) at 5:00 AM, your time\. These questions still work:$/,
    );
    await expect(chat.getByLabel("Your question")).toBeDisabled();
    await chat.getByTestId("starter").click();
    await expect(chat.getByTestId("answer-text").last()).toContainText("You have 30 days.");

    // Somebody new sees it as soon as the chat opens.
    const visitor = await (await browser.newContext({ timezoneId: "Asia/Karachi" })).newPage();
    await visitor.goto(SHOP);
    chat = await openChat(visitor);
    await expect(chat.getByTestId("closed")).toContainText("at 5:00 AM, your time.");
    await chat.getByTestId("starter").click();
    await expect(chat.getByTestId("answer-text")).toContainText("You have 30 days.");
    await visitor.context().close();
  });
});

test("works with blocked storage, a script that is added twice and a shop's wild styles", async ({ page }) => {
  await page.addInitScript(() => {
    const blocked = { get: () => { throw new DOMException("Storage is blocked.", "SecurityError"); } };
    Object.defineProperty(window, "sessionStorage", blocked);
    Object.defineProperty(window, "localStorage", blocked);
  });
  const wild = `<style>
    * { position: static !important; color: red !important; font: 40px serif !important; opacity: 0.2; }
    button, iframe, div, svg { all: unset; display: none !important; width: 3px !important; }
  </style>`;
  await openPage(page, `${LISTED}/wild`, wild + SCRIPT() + SCRIPT());
  await expect(page.locator("citedesk-widget")).toHaveCount(1);
  expect(await bubble(page).boundingBox()).toMatchObject({ width: 56, height: 56 });
  await expect(bubble(page)).toHaveCSS("color", "rgb(255, 255, 255)");
  const chat = await openChat(page);
  const answer = await askInChat(chat, "How long does shipping take?");
  await expect(answer.getByTestId("answer-text")).toContainText("3 to 5 working days");
  await askInChat(chat, "What about returns?");
  await expect(chat.getByTestId("answer")).toHaveCount(2);
});

test("an answer arrives although the connection broke half-way", async ({ page, context }) => {
  await page.goto(SHOP);
  const chat = await openChat(page);
  await askInChat(chat, "What about returns?");
  let cut = false;
  await page.route("**/api/widget/history", (route) => (cut ? route.abort("internetdisconnected") : route.continue()));
  await chat.getByLabel("Your question").fill("Tell me slowly: how long does shipping take?");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByTestId("step")).toHaveText(/^Reading/, { timeout: 30_000 });
  cut = true;
  await context.setOffline(true);
  await page.waitForTimeout(3000);
  cut = false;
  await context.setOffline(false);
  await expect(chat.getByTestId("answer")).toHaveCount(2, { timeout: 30_000 });
  await expect(chat.getByTestId("answer").last()).toContainText("Standard shipping takes 3 to 5 working days.", { timeout: 30_000 });
  await expect(chat.getByTestId("problem")).toHaveCount(0);
});

test("the bubble's icon can be read on any colour", async ({ page }) => {
  for (const color of ["#fde047", "#757575", "#777777", "#0f766e"]) {
    await page.route("**/api/widget/look/*", (route) =>
      route.fulfill({ json: { on: true, name: "Colours", color }, headers: { "access-control-allow-origin": "*" } }),
    );
    await openPage(page, `${LISTED}/colour-${color.slice(1)}`, SCRIPT());
    await expect(bubble(page)).toHaveCSS("color", readableOn(color) === "#ffffff" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)");
    await page.unroute("**/api/widget/look/*");
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the chat fills the screen, and doesn't cover the next page", async ({ page }) => {
    await page.goto(SHOP);
    let chat = await openChat(page);
    expect(await page.locator("citedesk-widget iframe").boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    await askInChat(chat, "How long does shipping take?");
    await chat.getByRole("button", { name: "Close the chat" }).click();
    await expect(page.locator("citedesk-widget iframe")).toBeHidden();

    await openChat(page);
    await page.goto(`${SHOP}/ridgeback-2`);
    await expect(bubble(page)).toBeVisible();
    await expect(page.locator("citedesk-widget iframe")).toHaveCount(0);
    chat = await openChat(page);
    await expect(chat.getByTestId("answer")).toHaveCount(1);
  });
});

test("only owners and admins see the page, a changed document drops saved answers, and off means off", async ({ page, browser }) => {
  const id = workspaceId(business.slug);
  const role = (name: string) =>
    sql(`set session_replication_role = replica; update public.workspace_members set role = ${literal(name)} where workspace_id = ${id};`);
  await signIn(page, business.email);
  role("agent");
  await page.goto(`/app/${business.slug}/widget`);
  await expect(page.getByText("Only owners and admins can change the chat on your website.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Widget", exact: true })).toHaveCount(0);
  role("owner");

  await openDocuments(page, business.slug);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete Returns policy.md" }).click();
  await expect(documentRow(page, "Returns policy.md")).toHaveCount(0);
  await page.getByRole("link", { name: "Widget", exact: true }).click();
  await expect(page.getByTestId("starter-row")).toContainText("No saved answer.");
  await expect(page.getByTestId("starter-answer")).toHaveCount(0);

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(SHOP);
  const chat = await openChat(visitor);
  await page.getByLabel("The widget is on").uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved. The widget is off.")).toBeVisible();
  await chat.getByLabel("Your question").fill("How long does shipping take?");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByTestId("problem")).toHaveText("This chat is switched off.");
  await visitor.context().close();

  const later = await (await browser.newContext()).newPage();
  await later.goto(SHOP);
  await later.waitForTimeout(1500);
  await expect(later.locator("citedesk-widget")).toHaveCount(0);
  await later.context().close();
});
