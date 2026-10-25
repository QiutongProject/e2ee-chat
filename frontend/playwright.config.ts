import { defineConfig, devices } from "@playwright/test";

/**
 * The project is served by real Nginx at https://localhost (self-signed).
 * Edge is the installed Chromium browser on this Windows host; set
 * PLAYWRIGHT_CHANNEL=chromium after `playwright install chromium` in CI.
 */
const channel = process.env.PLAYWRIGHT_CHANNEL ?? "msedge";
const baseURL = process.env.E2E_BASE_URL ?? "https://localhost";

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    // Local Nginx uses https://localhost; the Docker fixture explicitly sets
    // E2E_BASE_URL=http://localhost:8000 because it has no Nginx.
    baseURL,
    ignoreHTTPSErrors: true,
    headless: true,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        channel,
      },
    },
  ],
});
