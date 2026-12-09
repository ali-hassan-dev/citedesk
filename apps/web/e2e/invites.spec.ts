import { expect, test } from "@playwright/test";
import { createWorkspace, findLink, signIn, uniqueEmail, waitForEmail } from "./helpers";

test("an owner invites a teammate, who joins as an agent and sees only that workspace", async ({
  browser,
}) => {
  const ownerEmail = uniqueEmail("owner");
  const teammateEmail = uniqueEmail("teammate");

  // Two separate browsers, like two different people.
  const owner = await (await browser.newContext()).newPage();
  const teammate = await (await browser.newContext()).newPage();

  let sharedSlug = "";
  let privateSlug = "";
  let inviteLink = "";

  await test.step("the owner creates two workspaces", async () => {
    await signIn(owner, ownerEmail);
    privateSlug = await createWorkspace(owner, "Private Ledger");
    sharedSlug = await createWorkspace(owner, "Trailhead Gear");
  });

  await test.step("the owner invites the teammate as an agent", async () => {
    const since = new Date();
    await owner.goto(`/app/${sharedSlug}/settings/members`);
    await owner.getByLabel("Email").fill(teammateEmail);
    await owner.getByLabel("Role").selectOption("agent");
    await owner.getByRole("button", { name: "Send invite" }).click();
    await expect(owner.getByText(`Invite sent to ${teammateEmail}`)).toBeVisible();
    const pending = owner.getByRole("region", { name: "Pending invites" });
    await expect(pending.getByText(teammateEmail, { exact: true })).toBeVisible();

    const email = await waitForEmail(teammateEmail, since);
    expect(email.Subject).toContain("invited you to Trailhead Gear");
    inviteLink = findLink(email, /\/invite\//);
  });

  await test.step("the teammate opens the link, signs in and accepts", async () => {
    await signIn(teammate, teammateEmail, inviteLink);
    await expect(teammate.getByRole("heading", { name: "Join Trailhead Gear" })).toBeVisible();
    await teammate.getByRole("button", { name: "Accept invite" }).click();

    await expect(teammate).toHaveURL(new RegExp(`/app/${sharedSlug}$`));
    await expect(teammate.getByRole("heading", { level: 1, name: "Trailhead Gear" })).toBeVisible();
    await expect(teammate.getByText("Agent", { exact: true }).first()).toBeVisible();
  });

  await test.step("the same link can't be used twice", async () => {
    await teammate.goto(inviteLink);
    await expect(teammate.getByRole("heading", { name: "This invite link doesn't work" })).toBeVisible();
  });

  await test.step("an agent can't invite people", async () => {
    await teammate.goto(`/app/${sharedSlug}/settings/members`);
    await expect(teammate.getByRole("heading", { name: /Members/ })).toBeVisible();
    await expect(teammate.getByRole("heading", { name: "Invite a teammate" })).toHaveCount(0);
  });

  await test.step("the teammate can't open the owner's other workspace", async () => {
    await teammate.goto(`/app/${privateSlug}`);
    await expect(teammate.getByRole("heading", { name: "Workspace not found" })).toBeVisible();
    await expect(teammate.getByText("Private Ledger")).toHaveCount(0);
  });

  await test.step("the owner sees the new member", async () => {
    await owner.goto(`/app/${sharedSlug}/settings/members`);
    const row = owner.getByTestId("member-row").filter({ hasText: teammateEmail });
    await expect(row).toBeVisible();
    await expect(row.getByLabel(/Role for/)).toHaveValue("agent");
  });
});
