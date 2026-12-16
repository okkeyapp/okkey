import fs from "node:fs";

import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { listImportFormatOptions } from "@okkey/import";

import { gotoItemsUnlocked, gotoUnlocked } from "../helpers/auth";
import { resetE2eCatalog } from "../helpers/db";
import { E2E_MASTER_PASSWORD } from "../helpers/env";
import { applyTheme, dismissToasts, prepareCleanScreenshot } from "./helpers/cleanUi";
import { ensureReadmeAssetsDir, readmePngPath } from "./helpers/paths";
import { registerReadmeBootstrapAndUnlock } from "./helpers/register";
import {
  createCapsuleWithViews,
  enableCapsuleForceMaxViews,
  saveCapsuleAndReadPublicUrl,
  SEED,
  seedFolders,
  seedLoginItems,
  seedPendingInvites,
  seedSharedVault,
} from "./helpers/seed";

/**
 * Captures README PNGs into docs/assets/readme/.
 * Run via `yarn screenshots:readme` (not part of yarn test:browser).
 */
test.describe.configure({ mode: "serial" });

let browserRef: Browser;
let context: BrowserContext;
let page: Page;
let publicCapsuleUrl = "";

const IMPORT_FORMAT_COUNT = listImportFormatOptions().length;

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

async function shot(nn: string, scene: string, theme: "light" | "dark"): Promise<void> {
  await applyTheme(page, theme);
  await dismissToasts(page);
  await prepareCleanScreenshot(page);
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

  await registerReadmeBootstrapAndUnlock(page);
  await prepareCleanScreenshot(page);

  await seedFolders(page);
  await seedLoginItems(page);
  await seedSharedVault(page);
  await seedPendingInvites(page);
  await enableCapsuleForceMaxViews(page, 3);
});

test("0) hero — /items with folders, personal + shared vault", async () => {
  for (const theme of ["light", "dark"] as const) {
    // Full navigation re-runs applyStoredTheme() from main.tsx (class toggle alone can
    // race the items shell paint on the first unlocked frame).
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate((next) => {
      window.localStorage.setItem("okkey.theme", next);
    }, theme);
    await gotoItemsUnlocked(page, E2E_MASTER_PASSWORD);
    await applyTheme(page, theme);
    await prepareCleanScreenshot(page);

    await expect(page.getByText(SEED.sharedVaultName, { exact: false }).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(SEED.folders[0]!, { exact: false }).first()).toBeVisible();
    await expect(page.getByText(SEED.items[0]!.title, { exact: false }).first()).toBeVisible();

    const sidebarBg = await page.locator("aside, [data-sidebar], nav").first().evaluate((el) => {
      return window.getComputedStyle(el).backgroundColor;
    });
    if (theme === "dark") {
      // rgb channels should be low in dark theme (not near-white).
      const nums = sidebarBg.match(/\d+/g)?.map(Number) ?? [];
      expect(nums[0] ?? 255, `hero dark sidebar bg should be dark, got ${sidebarBg}`).toBeLessThan(80);
    }

    const out = readmePngPath("00", "hero", theme);
    await dismissToasts(page);
    await page.screenshot({ path: out, type: "png", animations: "disabled" });
    const size = fs.statSync(out).size;
    expect(size).toBeLessThan(1_000_000);
    expect(size).toBeGreaterThan(5_000);
  }
});

test("1) capsules — Views settings + public page", async () => {
  await createCapsuleWithViews(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/^views$/i).first()).toBeVisible();

  for (const theme of ["light", "dark"] as const) {
    await shot("01", "capsules-views", theme);
  }

  publicCapsuleUrl = await saveCapsuleAndReadPublicUrl(page);

  // Public page is anonymous — open in a clean context so chrome stays guest-only.
  for (const theme of ["light", "dark"] as const) {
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
  await gotoUnlocked(page, "/tools/import", E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);

  await expect(page.getByText(/^format$/i).first()).toBeVisible({ timeout: 30_000 });
  // Vault location also uses a combobox — target the format trigger by its selected label.
  const formatTrigger = page.getByRole("combobox").filter({ hasText: /Okkey \(json\)/i });
  await expect(formatTrigger).toBeVisible({ timeout: 15_000 });
  await formatTrigger.click();
  await expect(page.getByRole("option", { name: /Bitwarden \(json\)/i })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("option", { name: /1Password/i }).first()).toBeVisible();

  for (const theme of ["light", "dark"] as const) {
    // Re-open after theme toggle in case the list closed.
    if (!(await page.getByRole("option", { name: /Bitwarden \(json\)/i }).isVisible().catch(() => false))) {
      await formatTrigger.click();
      await expect(page.getByRole("option", { name: /Bitwarden \(json\)/i })).toBeVisible({
        timeout: 15_000,
      });
    }
    await shot("02", "import", theme);
  }
});

test("3) shared vault + members", async () => {
  await gotoUnlocked(page, "/settings/vaults", E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);
  await expect(page.getByText(SEED.sharedVaultName, { exact: false }).first()).toBeVisible({
    timeout: 30_000,
  });
  for (const theme of ["light", "dark"] as const) {
    await shot("03", "vaults", theme);
  }

  await gotoUnlocked(page, "/settings/members", E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);
  await expect(page.getByText(SEED.inviteEmails[0]!, { exact: false }).first()).toBeVisible({
    timeout: 30_000,
  });
  for (const theme of ["light", "dark"] as const) {
    await shot("03", "members", theme);
  }
});

test("4) system update dialog", async () => {
  await gotoItemsUnlocked(page, E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);

  const versionBtn = page.getByTestId("system-update-version");
  await expect(versionBtn).toBeVisible({ timeout: 60_000 });
  await versionBtn.click();

  await expect(page.getByRole("heading", { name: /system update/i })).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.getByText(/this instance is up to date|no feed is configured|offline package/i).first(),
  ).toBeVisible({ timeout: 30_000 });

  for (const theme of ["light", "dark"] as const) {
    await shot("04", "system-update", theme);
  }
});
