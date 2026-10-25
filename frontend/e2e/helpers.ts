import {
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import net from "node:net";

export const ALICE = "e2e_pw_alice";
export const BOB = "e2e_pw_bob";
export const PASSWORD = "ChatDemo_2026!";
export const BASE_URL = process.env.E2E_BASE_URL ?? "https://localhost";

function canConnect(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const finish = (value: boolean): void => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1_500);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export async function missingDependencies(
  request: APIRequestContext,
): Promise<string[]> {
  const missing: string[] = [];
  const checks: Array<[string, number]> = [["Daphne", 8000]];
  if (BASE_URL.startsWith("https://")) {
    checks.push(["Nginx HTTPS", 443]);
  }
  if (process.env.E2E_USE_DOCKER !== "1") {
    checks.push(["PostgreSQL", 5432], ["Redis", 6379]);
  }
  for (const [name, port] of checks) {
    if (!(await canConnect(port))) {
      missing.push(`${name} (port ${port})`);
    }
  }
  if (missing.length > 0) {
    return missing;
  }
  try {
    const response = await request.get("/", {
      failOnStatusCode: false,
      timeout: 5_000,
    });
    if (!response.ok()) {
      missing.push(`E2E base URL returned HTTP ${response.status()}`);
    }
  } catch (error) {
    missing.push(`E2E base URL request failed: ${String(error)}`);
  }
  return missing;
}

async function registerOrLogin(
  request: APIRequestContext,
  username: string,
): Promise<string> {
  const registration = await request.post("/api/auth/register/", {
    data: { username, password: PASSWORD },
    failOnStatusCode: false,
  });
  if (registration.status() === 201) {
    const body = await registration.json();
    return String(body.access);
  }

  const login = await request.post("/api/auth/token/", {
    data: { username, password: PASSWORD },
    failOnStatusCode: false,
  });
  if (!login.ok()) {
    throw new Error(
      `test user ${username} unavailable: register=${registration.status()} login=${login.status()}`,
    );
  }
  const body = await login.json();
  return String(body.access);
}

export async function seedUsers(request: APIRequestContext): Promise<void> {
  const aliceToken = await registerOrLogin(request, ALICE);
  await registerOrLogin(request, BOB);
  const add = await request.post("/api/chat/friends/add/", {
    headers: { Authorization: `Bearer ${aliceToken}` },
    data: { username: BOB },
    failOnStatusCode: false,
  });
  if (![200, 201].includes(add.status())) {
    throw new Error(`seed friendship failed: HTTP ${add.status()}`);
  }
}

export async function login(page: Page, username: string): Promise<void> {
  await page.goto("/login");
  await expect(page.locator(".login-card")).toBeVisible();
  await page.locator(".login-card input").nth(0).fill(username);
  await page.locator(".login-card input").nth(1).fill(PASSWORD);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.locator(".fingerprint")).not.toContainText("加载中", {
    timeout: 20_000,
  });
  await expect(page.locator(".sidebar")).toBeVisible();
}

export async function openDm(page: Page): Promise<void> {
  const link = page.locator('.nav-list a[href^="/chat/dm/"]').first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/chat\/dm\/\d+$/);
  await expect(page.locator(".security-code")).toBeVisible();
}

export async function confirmDmTrustIfNeeded(page: Page): Promise<void> {
  const overlay = page.locator(".trust-overlay");
  if (await overlay.isVisible()) {
    const shortCode = (
      await page.locator(".trust-short-code-value").textContent()
    )?.trim();
    if (shortCode === undefined || !/^\d{6}$/.test(shortCode)) {
      throw new Error(
        `DM trust short code unavailable: ${shortCode ?? "null"}`,
      );
    }
    await page.locator(".trust-code-input").fill(shortCode);
    await page.getByRole("button", { name: "确认验证" }).click();
    await expect(overlay).toBeHidden();
  }
  await expect(page.locator(".composer-input")).toBeEnabled({
    timeout: 20_000,
  });
}

export async function confirmGroupTrustIfNeeded(page: Page): Promise<void> {
  const banner = page.locator(".group-trust-banner");
  if (await banner.isVisible()) {
    const rows = page.locator(".group-trust-member");
    const count = await rows.count();
    for (let index = 0; index < count; index += 1) {
      const row = rows.nth(index);
      const code = (
        await row.locator(".group-trust-code strong").textContent()
      )?.trim();
      if (code === undefined || !/^\d{6}$/.test(code)) {
        throw new Error(
          `Group trust short code unavailable for row ${index}: ${code ?? "null"}`,
        );
      }
      await row.locator(".group-trust-code-input").fill(code);
    }
    await page.getByRole("button", { name: "全部确认" }).click();
    await expect(banner).toBeHidden();
  }
  await expect(page.locator(".composer-input")).toBeEnabled({
    timeout: 20_000,
  });
}

export async function newBobPage(browser: Browser): Promise<{
  context: BrowserContext;
  page: Page;
}> {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  return { context, page };
}

export function epochFromMeta(text: string | null): number | null {
  const match = text?.match(/epoch\s+(\d+)/i);
  return match === null ? null : Number(match[1]);
}
