import fs from "node:fs";

import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { listImportFormatOptions } from "@okkey/import";

import { gotoItemsUnlocked, gotoUnlocked } from "../helpers/auth";
import { resetE2eCatalog } from "../helpers/db";
import { E2E_MASTER_PASSWORD } from "../helpers/env";
import {
  applyTheme,
  assertThemeSurfaces,
  dismissToasts,
  prepareCleanScreenshot,
  setThemePreference,
} from "./helpers/cleanUi";
import { ensureReadmeAssetsDir, readmePngPath } from "./helpers/paths";
import { registerReadmeBootstrapAndUnlock } from "./helpers/register";
import {
  SEED,
  enableCapsuleForceMaxViews,
  seedFolders,
  seedLoginItems,
  seedPendingInvites,
  seedSharedVault,
} from "./helpers/seed";

/**
 * Captures README PNGs into docs/assets/readme/.
 * Run via `yarn screenshots:readme` (not part of yarn test:browser).
 *
 * Each light/dark frame sets theme preference, then performs a full navigation so
 * `applyStoredTheme()` runs on load — class-only toggles leave a mixed shell.
 */
test.describe.configure({ mode: "serial" });

let browserRef: Browser;
let context: BrowserContext;
let page: Page;
let publicCapsuleUrl = "";

const IMPORT_FORMAT_COUNT = listImportFormatOptions().length;
const THEMES = ["light", "dark"] as const;

test.beforeAll(async ({ browser }) => {
  ensureReadmeAssetsDir();
  await resetE2eCatalog();
  browserRef = browser;
  context = await browser.newContext({
    locale: "en-US",
    permissions: ["clipboard-read", "clipboard-write"],
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  page = await context.newPage();
});

test.afterAll(async () => {
  await context?.close();
  await resetE2eCatalog();
});

async function navigateWithTheme(path: string, theme: "light" | "dark"): Promise<void> {
  await setThemePreference(page, theme);
  await gotoUnlocked(page, path, E2E_MASTER_PASSWORD);
  await applyTheme(page, theme);
  await prepareCleanScreenshot(page);
}

async function navigateItemsWithTheme(theme: "light" | "dark"): Promise<void> {
  await setThemePreference(page, theme);
  await gotoItemsUnlocked(page, E2E_MASTER_PASSWORD);
  await applyTheme(page, theme);
  await prepareCleanScreenshot(page);
}

async function savePng(
  nn: string,
  scene: string,
  theme: "light" | "dark",
  options?: { expectDialog?: boolean },
): Promise<void> {
  await assertThemeSurfaces(page, theme, options);
  await dismissToasts(page);
  const out = readmePngPath(nn, scene, theme);
  await page.screenshot({ path: out, type: "png", animations: "disabled" });
  const size = fs.statSync(out).size;
  expect(size, `${out} should stay under ~1 MB`).toBeLessThan(1_000_000);
  expect(size).toBeGreaterThan(5_000);
}

test("bootstrap + seed fictional data", async () => {
  test.info().annotations.push({
    type: "note",
    description: `Import format count from packages/import registry: ${IMPORT_FORMAT_COUNT}`,
  });
  expect(IMPORT_FORMAT_COUNT).toBe(22);
  expect(listImportFormatOptions().find((o) => o.id === "okkeyzip")?.name).toBe("Okkey ZIP (with files)");
  expect(listImportFormatOptions().find((o) => o.id === "bitwardenzip")?.name).toBe(
    "Bitwarden ZIP (with files)",
  );

  await registerReadmeBootstrapAndUnlock(page);
  await prepareCleanScreenshot(page);

  await seedFolders(page);
  await seedLoginItems(page);
  await seedSharedVault(page);
  await seedPendingInvites(page);
  await enableCapsuleForceMaxViews(page, 3);
});

test("0) hero — /items with folders, personal + shared vault", async () => {
  for (const theme of THEMES) {
    await navigateItemsWithTheme(theme);

    await expect(page.getByText(SEED.sharedVaultName, { exact: false }).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(SEED.folders[0]!, { exact: false }).first()).toBeVisible();
    await expect(page.getByText(SEED.items[0]!.title, { exact: false }).first()).toBeVisible();

    await savePng("00", "hero", theme);
  }
});

test("1) capsules — Views settings + public page", async () => {
  for (const theme of THEMES) {
    await navigateWithTheme("/capsules?popup=newCapsule", theme);

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: /new capsule/i })).toBeVisible({
      timeout: 30_000,
    });
    await dialog.getByLabel(/^name$/i).fill(SEED.capsuleName);
    await dialog.getByPlaceholder(/enter the text you want to share/i).fill(SEED.capsuleText);

    const advanced = dialog.getByRole("button", { name: /advanced settings/i });
    await expect(advanced).toBeVisible({ timeout: 15_000 });
    await advanced.click();
    await expect(dialog.getByText(/^views$/i).first()).toBeVisible({ timeout: 10_000 });

    await savePng("01", "capsules-views", theme, { expectDialog: true });

    // Keep the dialog closed before the next theme navigation.
    await dialog.getByRole("button", { name: /^cancel$/i }).click();
    const leave = page.getByRole("heading", { name: /leave without saving/i });
    if (await leave.isVisible().catch(() => false)) {
      await page.getByRole("button", { name: /^continue$/i }).click();
    }
  }

  // Create once (any theme) to obtain the public link for the guest frames.
  await navigateWithTheme("/capsules?popup=newCapsule", "light");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /new capsule/i })).toBeVisible({
    timeout: 30_000,
  });
  await dialog.getByLabel(/^name$/i).fill(SEED.capsuleName);
  await dialog.getByPlaceholder(/enter the text you want to share/i).fill(SEED.capsuleText);
  const advanced = dialog.getByRole("button", { name: /advanced settings/i });
  await expect(advanced).toBeVisible({ timeout: 15_000 });
  await advanced.click();
  await dialog.getByRole("button", { name: /^save$/i }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await dismissToasts(page);
  publicCapsuleUrl = (await page.evaluate(async () => navigator.clipboard.readText())).trim();
  expect(publicCapsuleUrl).toMatch(/\/capsule\//);
  expect(publicCapsuleUrl).toMatch(/#key=/);

  for (const theme of THEMES) {
    const guest = await browserRef.newContext({
      locale: "en-US",
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      colorScheme: theme,
    });
    await guest.addInitScript((next) => {
      window.localStorage.setItem("okkey.theme", next);
    }, theme);
    const guestPage = await guest.newPage();
    try {
      await guestPage.goto(publicCapsuleUrl);
      await expect(guestPage.getByRole("heading", { name: /okkey secure capsule/i })).toBeVisible({
        timeout: 60_000,
      });
      await expect(guestPage.getByText(SEED.capsuleText, { exact: false }).first()).toBeVisible({
        timeout: 60_000,
      });
      await applyTheme(guestPage, theme);
      await assertThemeSurfaces(guestPage, theme);
      await dismissToasts(guestPage);
      const out = readmePngPath("01", "capsules-public", theme);
      await guestPage.screenshot({ path: out, type: "png", animations: "disabled" });
      const size = fs.statSync(out).size;
      expect(size).toBeLessThan(1_000_000);
      expect(size).toBeGreaterThan(5_000);
    } finally {
      await guest.close();
    }
  }
});

test("2) import — format list open", async () => {
  for (const theme of THEMES) {
    await navigateWithTheme("/tools/import", theme);

    await expect(page.getByText(/^format$/i).first()).toBeVisible({ timeout: 30_000 });
    const formatTrigger = page.getByRole("combobox").filter({ hasText: /Okkey \(json\)/i });
    await expect(formatTrigger).toBeVisible({ timeout: 15_000 });
    await formatTrigger.click();
    await expect(page.getByRole("option", { name: /Bitwarden \(json\)/i })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("option", { name: /Okkey ZIP \(with files\)/i })).toBeVisible();
    await expect(page.getByRole("option", { name: /Bitwarden ZIP \(with files\)/i })).toBeVisible();
    await expect(page.getByRole("option", { name: /с файлами/i })).toHaveCount(0);

    await savePng("02", "import", theme);
  }
});

test("3) shared vault + members", async () => {
  for (const theme of THEMES) {
    await navigateWithTheme("/settings/vaults", theme);
    await expect(page.getByText(SEED.sharedVaultName, { exact: false }).first()).toBeVisible({
      timeout: 30_000,
    });
    await savePng("03", "vaults", theme);
  }

  for (const theme of THEMES) {
    await navigateWithTheme("/settings/members", theme);
    await expect(page.getByText(SEED.inviteEmails[0]!, { exact: false }).first()).toBeVisible({
      timeout: 30_000,
    });
    await savePng("03", "members", theme);
  }
});

test("4) system update dialog", async () => {
  for (const theme of THEMES) {
    await navigateWithTheme("/items?popup=systemUpdate", theme);

    await expect(page.getByRole("heading", { name: /system update/i })).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.getByText(/this instance is up to date|no feed is configured|offline package/i).first(),
    ).toBeVisible({ timeout: 30_000 });

    await savePng("04", "system-update", theme, { expectDialog: true });
  }
});
