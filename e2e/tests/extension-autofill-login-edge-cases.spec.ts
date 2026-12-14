import fs from "node:fs";

import { expect, test } from "@playwright/test";

import {
  gotoItemsUnlocked,
  registerBootstrapAndUnlock,
} from "../helpers/auth";
import { resetE2eCatalog } from "../helpers/db";
import { E2E_MASTER_PASSWORD, uniqueEmail } from "../helpers/env";
import {
  applyFillToFocusedSelector,
  extensionBuildReady,
  queryAutofillLoginItemId,
  startAutofillFixtureServer,
  unlockExtensionVault,
} from "../helpers/extensionAutofill";
import { createLoginItem } from "../helpers/items";

/**
 * E2E: off-screen honeypot password must not flip login → register, and
 * parser-dropped nested forms must still pair username + orphan password.
 */
test.describe("extension autofill login edge cases", () => {
  test.skip(
    process.env.E2E_EXTENSION !== "1" || !extensionBuildReady(),
    "set E2E_EXTENSION=1 and run yarn build:extension:chromium",
  );

  test("off-screen password trap fills visible login fields only", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    await resetE2eCatalog();

    const email = uniqueEmail("offscreen-trap");
    const master = E2E_MASTER_PASSWORD;
    const title = "Offscreen Trap Login";
    const username = "trap-alice@example.com";
    const password = "OffscreenTrap-Secret-9f1a";
    const fixtureServer = await startAutofillFixtureServer({
      fileName: "offscreen-password-trap.html",
      pathSuffix: "offscreen-password-trap",
    });
    const siteUrl = fixtureServer.url;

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
        await page.goto(siteUrl, { waitUntil: "load" });
        await expect(page.locator("#user")).toBeVisible({ timeout: 15_000 });

        const itemId = await queryAutofillLoginItemId({
          popup: unlocked.popup,
          pageUrl: siteUrl,
        });

        await applyFillToFocusedSelector({
          context: unlocked.context,
          page,
          itemId,
          focusSelector: "#user",
        });

        await expect(page.locator("#user")).toHaveValue(username, { timeout: 15_000 });
        await expect(page.locator("#pass")).toHaveValue(password, { timeout: 15_000 });
        await expect(page.locator("#trap")).toHaveValue("");
      } finally {
        await unlocked.context.close();
        fs.rmSync(unlocked.userDataDir, { recursive: true, force: true });
      }
    } finally {
      await context.close();
      await fixtureServer.close();
    }
  });

  test("nested form pairs orphan password and leaves search empty", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    await resetE2eCatalog();

    const email = uniqueEmail("nested-form");
    const master = E2E_MASTER_PASSWORD;
    const title = "Nested Form Login";
    const username = "nested-alice@example.com";
    const password = "NestedForm-Secret-4b8c";
    const fixtureServer = await startAutofillFixtureServer({
      fileName: "nested-form-login.html",
      pathSuffix: "nested-form-login",
    });
    const siteUrl = fixtureServer.url;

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
        await page.goto(siteUrl, { waitUntil: "load" });
        await expect(page.locator("#user")).toBeVisible({ timeout: 15_000 });

        const itemId = await queryAutofillLoginItemId({
          popup: unlocked.popup,
          pageUrl: siteUrl,
        });

        await applyFillToFocusedSelector({
          context: unlocked.context,
          page,
          itemId,
          focusSelector: "#user",
        });

        await expect(page.locator("#user")).toHaveValue(username, { timeout: 15_000 });
        await expect(page.locator("#pass")).toHaveValue(password, { timeout: 15_000 });
        await expect(page.locator("#q")).toHaveValue("");
      } finally {
        await unlocked.context.close();
        fs.rmSync(unlocked.userDataDir, { recursive: true, force: true });
      }
    } finally {
      await context.close();
      await fixtureServer.close();
    }
  });

  test("multi-step SPA: username fill then password step continues same credential", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    await resetE2eCatalog();

    const email = uniqueEmail("multi-step-spa");
    const master = E2E_MASTER_PASSWORD;
    const title = "Multi Step SPA Login";
    const username = "multistep-alice@example.com";
    const password = "MultiStep-Secret-7d2e";
    const fixtureServer = await startAutofillFixtureServer({
      fileName: "multi-step-spa.html",
      pathSuffix: "multi-step-spa",
    });
    const siteUrl = fixtureServer.url;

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
        await page.goto(siteUrl, { waitUntil: "load" });
        await expect(page.locator("#user")).toBeVisible({ timeout: 15_000 });

        const itemId = await queryAutofillLoginItemId({
          popup: unlocked.popup,
          pageUrl: siteUrl,
        });

        await applyFillToFocusedSelector({
          context: unlocked.context,
          page,
          itemId,
          focusSelector: "#user",
        });
        // Username-only step must not auto-submit/navigate away (GET ?username=…).
        await expect(page).toHaveURL(/\/multi-step-spa(?:#|$|\?)/, { timeout: 5_000 });
        await expect(page.locator("#user")).toHaveValue(username, { timeout: 15_000 });

        await page.locator("#next").click();
        await expect(page.locator("#pass")).toBeVisible({ timeout: 15_000 });
        // Watcher should continue; focus as a fallback for preferred multi-step fill.
        if ((await page.locator("#pass").inputValue()) === "") {
          await page.locator("#pass").click();
        }
        await expect(page.locator("#pass")).toHaveValue(password, { timeout: 20_000 });
      } finally {
        await unlocked.context.close();
        fs.rmSync(unlocked.userDataDir, { recursive: true, force: true });
      }
    } finally {
      await context.close();
      await fixtureServer.close();
    }
  });

  test("iframe login frame fixture fills when opened as the matched origin", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    await resetE2eCatalog();

    const email = uniqueEmail("iframe-login");
    const master = E2E_MASTER_PASSWORD;
    const title = "Iframe Login Frame";
    const username = "iframe-alice@example.com";
    const password = "IframeLogin-Secret-3c9a";
    // Serve the frame document itself (allFrames CS uses this URL for origin match).
    const fixtureServer = await startAutofillFixtureServer({
      fileName: "iframe-login-frame.html",
      pathSuffix: "iframe-login-frame",
    });
    const siteUrl = fixtureServer.url;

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
        await page.goto(siteUrl, { waitUntil: "load" });
        await expect(page.locator("#user")).toBeVisible({ timeout: 15_000 });

        const itemId = await queryAutofillLoginItemId({
          popup: unlocked.popup,
          pageUrl: siteUrl,
        });

        await applyFillToFocusedSelector({
          context: unlocked.context,
          page,
          itemId,
          focusSelector: "#user",
        });

        await expect(page.locator("#user")).toHaveValue(username, { timeout: 15_000 });
        await expect(page.locator("#pass")).toHaveValue(password, { timeout: 15_000 });
      } finally {
        await unlocked.context.close();
        fs.rmSync(unlocked.userDataDir, { recursive: true, force: true });
      }
    } finally {
      await context.close();
      await fixtureServer.close();
    }
  });
});
