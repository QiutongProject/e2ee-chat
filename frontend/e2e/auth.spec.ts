import { expect, test } from "@playwright/test";

import {
  ALICE,
  login,
  missingDependencies,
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

test("login and identity persistence", async ({ page }) => {
  await login(page, ALICE);

  const before = await page.evaluate(async () => {
    return await new Promise<{ publicKeyRaw: string; createdAt: string } | null>(
      (resolve, reject) => {
        const request = indexedDB.open("chat-e2ee", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("keys", "readonly");
          const get = transaction.objectStore("keys").get("identity");
          get.onsuccess = () => {
            const value = get.result as
              | { publicKeyRaw: string; createdAt: string }
              | undefined;
            database.close();
            resolve(
              value === undefined
                ? null
                : {
                    publicKeyRaw: value.publicKeyRaw,
                    createdAt: value.createdAt,
                  },
            );
          };
          get.onerror = () => reject(get.error);
        };
      },
    );
  });
  expect(before?.publicKeyRaw).toBeTruthy();

  await page.reload();
  await expect(page).toHaveURL(/\/login$/);

  const after = await page.evaluate(async () => {
    return await new Promise<{ publicKeyRaw: string; createdAt: string } | null>(
      (resolve, reject) => {
        const request = indexedDB.open("chat-e2ee", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("keys", "readonly");
          const get = transaction.objectStore("keys").get("identity");
          get.onsuccess = () => {
            const value = get.result as
              | { publicKeyRaw: string; createdAt: string }
              | undefined;
            database.close();
            resolve(
              value === undefined
                ? null
                : {
                    publicKeyRaw: value.publicKeyRaw,
                    createdAt: value.createdAt,
                  },
            );
          };
          get.onerror = () => reject(get.error);
        };
      },
    );
  });

  expect(after?.publicKeyRaw).toBe(before?.publicKeyRaw);
  expect(after?.createdAt).toBe(before?.createdAt);
});
