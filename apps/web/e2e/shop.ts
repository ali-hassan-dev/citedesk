import { type ChildProcess, spawn } from "node:child_process";
import { type Server, createServer } from "node:http";
import path from "node:path";
import { type FrameLocator, type Page, expect } from "@playwright/test";
import { documentRow, files, literal, openDocuments, sql, uploadThroughButton } from "./documents-helpers";
import { createWorkspace, signIn, uniqueEmail } from "./helpers";

// Helpers for the widget tests: a business with a widget, and the demo shop
// on 127.0.0.1. The app is on localhost, so to the browser the shop is a
// different website, like a real one. Two ports on localhost would not be.

export const SHOP = "http://127.0.0.1:4000";
/** Made-up pages on a website that is on the widget's list, and on one that isn't. */
export const LISTED = "http://127.0.0.1:4001";
export const OTHER = "http://127.0.0.1:4002";
export const APP = "http://localhost:3000";
export const STARTER = "Can I return unworn items?";

export type Business = { slug: string; key: string; email: string };

/** Starts the demo shop, with this widget's key in its pages. */
export async function openShop(key: string): Promise<ChildProcess> {
  const script = path.resolve(import.meta.dirname, "../../demo-store/serve.mjs");
  const shop = spawn(process.execPath, [script], {
    env: { ...process.env, WIDGET_KEY: key, CITEDESK_URL: APP, PORT: new URL(SHOP).port },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve, reject) => {
    shop.stdout!.once("data", resolve);
    shop.once("exit", (code) => reject(new Error(`The demo shop stopped with code ${code}. Is port 4000 in use?`)));
  });
  return shop;
}

const pages = new Map<string, string>();
let servers: Server[] = [];

/** Shows a page of our own making. A page faked with page.route() doesn't count as local, so browsers don't let it reach the app. */
export async function openPage(page: Page, address: string, html: string): Promise<void> {
  if (servers.length === 0) {
    servers = [LISTED, OTHER].map((site) =>
      createServer((request, response) => {
        response.setHeader("content-type", "text/html");
        response.end(`<!doctype html><html lang="en"><body>${pages.get(site + request.url) ?? ""}</body></html>`);
      }).listen(Number(new URL(site).port), "127.0.0.1"),
    );
  }
  pages.set(address, html);
  await page.goto(address);
}

export const closePages = () => servers.forEach((server) => server.close());

/** Creates a workspace with two indexed documents, through the pages an owner uses. */
export async function createBusiness(page: Page, name: string): Promise<Omit<Business, "key">> {
  const email = uniqueEmail("widget");
  await signIn(page, email);
  const slug = await createWorkspace(page, name);
  await openDocuments(page, slug);
  await uploadThroughButton(page, [files.pdf("Shipping guide.pdf"), files.markdown("Returns policy.md")]);
  for (const document of ["Shipping guide.pdf", "Returns policy.md"]) {
    await expect(documentRow(page, document).getByTestId("document-status")).toHaveText("Ready", { timeout: 60_000 });
  }
  return { slug, email };
}

export const workspaceId = (slug: string) => `(select id from public.workspaces where slug = ${literal(slug)})`;

/** Every test's visitor has the same address, so each test starts the day again. */
export const newDay = () => sql("delete from private.chat_events; delete from private.chat_usage_days;");

export const bubble = (page: Page) => page.locator("citedesk-widget").getByRole("button");

export const chatFrame = (page: Page): FrameLocator => page.frameLocator("citedesk-widget iframe");

/** Opens the chat with a click on the bubble, and waits until it is connected. */
export async function openChat(page: Page): Promise<FrameLocator> {
  await bubble(page).click();
  const chat = chatFrame(page);
  await expect(chat.getByText("AI assistant", { exact: true })).toBeVisible({ timeout: 20_000 });
  return chat;
}

/** Asks a question and waits for the whole answer. */
export async function askInChat(chat: FrameLocator, question: string) {
  const count = await chat.getByTestId("answer").count();
  await chat.getByLabel("Your question").fill(question);
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByTestId("answer")).toHaveCount(count + 1, { timeout: 30_000 });
  await expect(chat.getByTestId("step")).toHaveCount(0, { timeout: 30_000 });
  return chat.getByTestId("answer").last();
}
