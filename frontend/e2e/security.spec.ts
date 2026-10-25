import { expect, test } from "@playwright/test";

import {
  ALICE,
  BASE_URL,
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

test("HTTPS secure context, WSS URL and no CSP violations", async ({
  page,
  browser,
}) => {
  test.skip(
    !BASE_URL.startsWith("https://"),
    "CSP/WSS test requires Nginx HTTPS; Docker HTTP mode skips it",
  );
  const bob = await newBobPage(browser);
  try {
    await login(page, ALICE);
    await login(bob.page, BOB);

    const wsUrls: string[] = [];
    const violations: string[] = [];
    page.on("websocket", (socket) => {
      wsUrls.push(socket.url());
    });
    page.on("console", (message) => {
      const text = message.text();
      if (
        (message.type() === "error" || message.type() === "warning") &&
        /Content Security Policy|Mixed Content|Refused to connect/i.test(text)
      ) {
        violations.push(text);
      }
    });
    page.on("pageerror", (error) => {
      violations.push(error.message);
    });

    await openDm(page);
    await confirmDmTrustIfNeeded(page);

    expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
    expect(
      await page.evaluate(() => Boolean(window.crypto?.subtle)),
    ).toBe(true);

    await expect
      .poll(() => wsUrls.length, { timeout: 20_000 })
      .toBeGreaterThan(0);
    const wsUrl = wsUrls.find((url) => url.includes("/ws/chat/dm/"));
    expect(wsUrl).toMatch(/^wss:\/\/localhost\/ws\/chat\/dm\/\d+\/?$/);

    // Give the socket handshake/log events a turn to settle.
    await expect(page.locator(".connection-status")).toHaveText("已连接", {
      timeout: 20_000,
    });
    expect(wsUrls.some((url) => url.startsWith("wss://"))).toBe(true);
    expect(violations).toEqual([]);
  } finally {
    await bob.context.close();
  }
});
