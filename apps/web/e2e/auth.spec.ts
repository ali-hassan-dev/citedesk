import { expect, test } from "@playwright/test";
import { createWorkspace, signIn, uniqueEmail } from "./helpers";

test("a visitor is sent to sign in, then lands where they wanted to go", async ({ page }) => {
  const email = uniqueEmail("visitor");

  await signIn(page, email, "/app");

  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole("heading", { name: "Your workspaces" })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
});

test("a new user creates a workspace and becomes its owner", async ({ page }) => {
  await signIn(page, uniqueEmail("founder"));

  const slug = await createWorkspace(page, "Summit Supply");

  expect(slug).toMatch(/^summit-supply/);
  await expect(page.getByText("Owner", { exact: true }).first()).toBeVisible();

  await page.goto("/app");
  await expect(page.getByRole("link", { name: /Summit Supply/ })).toBeVisible();
});

test("signing out ends the session", async ({ page }) => {
  await signIn(page, uniqueEmail("leaver"));
  await expect(page).toHaveURL(/\/app/);

  await page.getByRole("button", { name: "Sign out" }).click();

  await expect(page).toHaveURL(/\/login/);
  await page.goto("/app");
  await expect(page).toHaveURL(/\/login\?next=%2Fapp/);
});

test("a tampered sign-in link shows a clear error", async ({ page }) => {
  await page.goto("/auth/callback?code=not-a-real-code&next=/app");

  await expect(page).toHaveURL(/\/login\?error=link/);
  await expect(page.getByRole("alert")).toContainText("That sign-in link didn't work");
});
