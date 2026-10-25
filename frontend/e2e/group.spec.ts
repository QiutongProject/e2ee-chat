import { expect, test } from "@playwright/test";

import {
  ALICE,
  BOB,
  confirmGroupTrustIfNeeded,
  epochFromMeta,
  login,
  missingDependencies,
  newBobPage,
  seedUsers,
} from "./helpers";

test.beforeEach(async ({ request }) => {
  const missing = await missingDependencies(request);
  if (missing.length > 0) {
    const reason = `E2E dependencies not ready: ${missing.join("; ")}`;
    console.log(`SKIP: ${reason}`);
    test.skip(true, reason);
  }
  try {
    await seedUsers(request);
  } catch (error) {
    const reason = `E2E seed failed: ${String(error)}`;
    console.log(`SKIP: ${reason}`);
    test.skip(true, reason);
  }
});

test("group key rotation requires confirmation and increments epoch", async ({
  page,
  browser,
}) => {
  const bob = await newBobPage(browser);
  try {
    await login(page, ALICE);
    await login(bob.page, BOB);

    const groupName = `E2E Group ${Date.now()}`;
    await page
      .locator('.group-form input[placeholder="群组名称"]')
      .fill(groupName);
    await page
      .locator(".member-option")
      .filter({ hasText: BOB })
      .locator("input")
      .check();
    await page
      .getByRole("button", { name: "创建群组", exact: true })
      .click();
    await expect(page).toHaveURL(/\/chat\/group\/\d+$/);

    await expect(page.locator(".group-trust-banner")).toBeVisible();
    await confirmGroupTrustIfNeeded(page);
    await expect(page.locator(".group-trust-banner")).toBeHidden();
    await expect(page.locator(".composer-input")).toBeEnabled();

    const groupItem = page
      .locator(".sidebar .nav-list li")
      .filter({ hasText: groupName });
    await expect(groupItem).toBeVisible();
    expect(epochFromMeta(await groupItem.locator(".nav-meta").textContent())).toBe(1);

    await groupItem
      .getByRole("button", { name: "轮换群组密钥" })
      .click();
    const dialog = page.locator(".modal-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("当前 epoch：1 → 2");
    await expect(dialog).toContainText(ALICE);
    await expect(dialog).toContainText(BOB);
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();
    expect(epochFromMeta(await groupItem.locator(".nav-meta").textContent())).toBe(1);

    await groupItem
      .getByRole("button", { name: "轮换群组密钥" })
      .click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "确认轮换" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator(".banner-success")).toContainText(
      "密钥已轮换到 epoch 2",
    );
    await expect(groupItem.locator(".nav-meta")).toContainText("epoch 2");

    await page.getByRole("button", { name: "刷新群组密钥" }).click();
    await expect(
      page.getByRole("button", { name: "刷新群组密钥" }),
    ).toBeEnabled();

    // Bob refreshes, logs in again (JWT is memory-only) and opens the group.
    await bob.page.reload();
    await expect(bob.page).toHaveURL(/\/login$/);
    await login(bob.page, BOB);
    const bobGroupLink = bob.page
      .locator(".nav-list a")
      .filter({ hasText: groupName });
    await expect(bobGroupLink).toBeVisible();
    await bobGroupLink.click();
    await expect(bob.page).toHaveURL(/\/chat\/group\/\d+$/);

    await expect(bob.page.locator(".group-trust-banner")).toBeVisible();
    await confirmGroupTrustIfNeeded(bob.page);
    await expect(bob.page.locator(".group-trust-banner")).toBeHidden();
    await expect(bob.page.locator(".composer-input")).toBeEnabled();

    const groupMessage = `group-hello-${Date.now()}`;
    await bob.page.locator(".composer-input").fill(groupMessage);
    await bob.page.getByRole("button", { name: "发送", exact: true }).click();
    await expect(
      page.locator(".message-text").filter({ hasText: groupMessage }),
    ).toBeVisible({ timeout: 20_000 });
  } finally {
    await bob.context.close();
  }
});
