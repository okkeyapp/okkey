import fs from "node:fs";

import { expect, test } from "@playwright/test";

import {
  gotoItemsUnlocked,
  registerBootstrapAndUnlock,
} from "../helpers/auth";
import { resetE2eCatalog } from "../helpers/db";
import { E2E_BASE_URL, E2E_MASTER_PASSWORD, uniqueEmail } from "../helpers/env";
import {
  applyFillToFocusedShadowLogin,
  extensionBuildReady,
  queryAutofillLoginItemId,
  readOpenShadowLoginFixture,
  unlockExtensionVault,
} from "../helpers/extensionAutofill";
import { createLoginItem } from "../helpers/items";

/**
 * E2E: login fields inside an OPEN shadow root must receive username + password
 * when the content script applies a vault fill (applyFill runtime message).
 */
test.describe("extension open-shadow autofill", () => {
  test.skip(
    process.env.E2E_EXTENSION !== "1" || !extensionBuildReady(),
    "set E2E_EXTENSION=1 and run yarn build:extension:chromium",
  );

  test("fills username and password inside an open shadow root", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    await resetE2eCatalog();

    const email = uniqueEmail("shadow-fill");
    const master = E2E_MASTER_PASSWORD;
    const title = "Shadow Login";
    const username = "shadow-alice@example.com";
    const password = "ShadowFill-Secret-7c2e";
    const siteUrl = `${E2E_BASE_URL.replace(/\/$/, "")}/okkey-e2e-shadow-login`;

    const context = await browser.newContext({
      locale: "en-US",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const trustPage = await context.newPage();

    try {
      await registerBootstrapAndUnlock(trustPage, {
        email,
        masterPassword: master,
      });
      await gotoItemsUnlocked(trustPage, master);
      await createLoginItem(trustPage, {
        title,
        login: username,
        password,
        url: siteUrl,
      });

      const unlocked = await unlockExtensionVault({
        trustPage,
        email,
        masterPassword: master,
        itemTitle: title,
      });

      try {
        const page = await unlocked.context.newPage();
        await page.route("**/okkey-e2e-shadow-login*", async (route) => {
          await route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: readOpenShadowLoginFixture(),
          });
        });
        await page.goto(siteUrl, { waitUntil: "domcontentloaded" });

        // Fixture inline script attaches the open shadow root.
        await expect(page.locator("#host")).toBeVisible();
        await expect(page.locator("#host").locator("#su")).toBeVisible({
          timeout: 15_000,
        });

        const itemId = await queryAutofillLoginItemId({
          popup: unlocked.popup,
          pageUrl: siteUrl,
        });

        await applyFillToFocusedShadowLogin({
          context: unlocked.context,
          page,
          itemId,
        });

        await expect(page.locator("#host").locator("#su")).toHaveValue(username, {
          timeout: 15_000,
        });
        await expect(page.locator("#host").locator("#sp")).toHaveValue(password, {
          timeout: 15_000,
        });
      } finally {
        await unlocked.context.close();
        fs.rmSync(unlocked.userDataDir, { recursive: true, force: true });
      }
    } finally {
      await context.close();
    }
  });
});
