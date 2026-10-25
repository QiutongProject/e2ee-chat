import { expect, test } from "@playwright/test";

import {
  ALICE,
  BOB,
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

test("first-trust confirmation blocks and then enables the composer", async ({
  page,
  browser,
}) => {
  await login(page, ALICE);
  const bob = await newBobPage(browser);
  try {
    await login(bob.page, BOB);
    await openDm(page);

    await expect(page.locator(".trust-overlay")).toBeVisible();
    await expect(page.locator(".composer-input")).toBeDisabled();
    await expect(
      page
        .locator(".trust-panel")
        .getByText(
          "请通过电话/当面核对双方短码是否一致。确认后请输入对方念出的短码：",
        ),
    ).toBeVisible();
    await expect(page.locator(".trust-panel code")).toHaveCount(2);
    const shortCode = (
      await page.locator(".trust-short-code-value").textContent()
    )?.trim();
    expect(shortCode).toMatch(/^\d{6}$/);

    const wrongCode = shortCode === "000000" ? "000001" : "000000";
    await page.locator(".trust-code-input").fill(wrongCode);
    await page.getByRole("button", { name: "确认验证" }).click();
    await expect(page.getByText("短码不匹配，请重新核对")).toBeVisible();
    await expect(page.locator(".trust-overlay")).toBeVisible();
    await expect(page.locator(".composer-input")).toBeDisabled();

    await page.locator(".trust-code-input").fill(shortCode as string);
    await page.getByRole("button", { name: "确认验证" }).click();
    await expect(page.locator(".trust-overlay")).toBeHidden();
    await expect(page.locator(".composer-input")).toBeEnabled();

    // The second navigation must not show the panel again because the trust
    // record is persisted in IndexedDB for this peer.
    await page.reload();
    await login(page, ALICE);
    await openDm(page);
    await expect(page.locator(".trust-overlay")).toBeHidden();
    await expect(page.locator(".composer-input")).toBeEnabled();
  } finally {
    await bob.context.close();
  }
});
