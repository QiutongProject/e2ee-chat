import { expect, test } from "@playwright/test";

import {
  ALICE,
  BOB,
  confirmDmTrustIfNeeded,
  login,
  missingDependencies,
  newBobPage,
  openDm,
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

test("DM encrypted round-trip and sender placeholder", async ({
  page,
  browser,
}) => {
  const bob = await newBobPage(browser);
  try {
    await login(page, ALICE);
    await login(bob.page, BOB);
    await openDm(page);
    await openDm(bob.page);
    await confirmDmTrustIfNeeded(page);
    await confirmDmTrustIfNeeded(bob.page);

    const message = `hello-${Date.now()}`;
    await page.locator(".composer-input").fill(message);
    await page.getByRole("button", { name: "发送", exact: true }).click();

    await expect(page.locator(".sent-label")).toHaveText("已发送");
    await expect(
      page.locator(".message-text").filter({ hasText: message }),
    ).toHaveCount(0);
    await expect(
      bob.page.locator(".message-text").filter({ hasText: message }),
    ).toBeVisible({ timeout: 20_000 });
  } finally {
    await bob.context.close();
  }
});
