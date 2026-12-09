import { type Page, expect } from "@playwright/test";

// Helpers for the end-to-end tests. Local Supabase delivers every email to
// Mailpit, a test inbox with an HTTP API, so the tests can read the real
// sign-in and invite emails and click the links inside them.

const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";

type MailpitSummary = { ID: string; Created: string; Subject: string };
type MailpitMessage = { Subject: string; Text: string; HTML: string };

/** A fresh address for each run, so runs never see each other's emails. */
export function uniqueEmail(name: string): string {
  return `${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@citedesk.test`;
}

/** Waits for the newest email to this address that arrived after `since`. */
export async function waitForEmail(to: string, since: Date, timeoutMs = 20_000): Promise<MailpitMessage> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const query = encodeURIComponent(`to:"${to}"`);
    const search = await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}`);
    if (search.ok) {
      const { messages } = (await search.json()) as { messages: MailpitSummary[] };
      const newest = messages
        .filter((message) => new Date(message.Created).getTime() >= since.getTime() - 1000)
        .sort((a, b) => b.Created.localeCompare(a.Created))[0];
      if (newest) {
        const response = await fetch(`${MAILPIT_URL}/api/v1/message/${newest.ID}`);
        return (await response.json()) as MailpitMessage;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`No email to ${to} arrived within ${timeoutMs} ms`);
}

/** The first link in the email whose address matches the pattern. */
export function findLink(message: MailpitMessage, pattern: RegExp): string {
  const links = `${message.Text}\n${message.HTML}`.match(/https?:\/\/[^\s"'<>]+/g) ?? [];
  const link = links.map((value) => value.replaceAll("&amp;", "&")).find((value) => pattern.test(value));
  if (!link) throw new Error(`No link matching ${pattern} in email "${message.Subject}"`);
  return link;
}

/**
 * Signs in through the real magic link flow: request the link, read it from
 * the inbox, open it. Pass `startAt` to begin from a protected page.
 */
export async function signIn(page: Page, email: string, startAt = "/login"): Promise<void> {
  const since = new Date();
  await page.goto(startAt);
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();

  const message = await waitForEmail(email, since);
  await page.goto(findLink(message, /\/auth\/v1\/verify/));
}

/** Creates a workspace from the workspaces page and returns its slug. */
export async function createWorkspace(page: Page, name: string): Promise<string> {
  await page.goto("/app");
  await page.getByLabel("Business name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const slug = new URL(page.url()).pathname.split("/")[2];
  if (!slug) throw new Error(`No workspace slug in ${page.url()}`);
  return slug;
}
