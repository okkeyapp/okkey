import { expect, type Page } from "@playwright/test";

import {
  expectNoPersistedServerKeyShare,
  expectNoVaultUnlockSecretsInWebStorage,
  unlockWithMasterPassword,
} from "../../helpers/auth";
import { E2E_BASE_URL, E2E_MASTER_PASSWORD, E2E_SETUP_CODE } from "../../helpers/env";
import { clickAfterToast } from "../../helpers/toasts";
import { SEED } from "./seed";

function publicAppUrl(): string {
  return (process.env.PUBLIC_APP_BASE_URL ?? E2E_BASE_URL).trim().replace(/\/$/, "");
}

/** First-run bootstrap with fictional README seed identity (not the generic e2e labels). */
export async function registerReadmeBootstrapAndUnlock(page: Page): Promise<void> {
  const masterPassword = E2E_MASTER_PASSWORD;

  await page.goto("/setup");
  await expect(page.getByRole("heading", { name: /first-run setup/i })).toBeVisible({
    timeout: 30_000,
  });
  const setupCodeInput = page.locator("#setup-code");
  await expect(setupCodeInput).toBeVisible({ timeout: 30_000 });
  await setupCodeInput.fill(E2E_SETUP_CODE);
  await expect(page.getByRole("button", { name: /^continue$/i })).toBeEnabled({ timeout: 10_000 });
  await page.getByRole("button", { name: /^continue$/i }).click();

  await expect(page.getByTestId("setup-mail-step")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: /skip for now/i }).click();

  await expect(page.getByRole("heading", { name: /server address/i })).toBeVisible({
    timeout: 30_000,
  });
  await page.locator("#setup-public-app-url").fill(publicAppUrl());
  await page.getByRole("button", { name: /^continue$/i }).click();

  await expect(page.getByRole("heading", { name: /^workspace$/i })).toBeVisible({
    timeout: 30_000,
  });
  await page.locator("#setup-owner-email").fill(SEED.ownerEmail);
  await page.locator("#setup-first-name").fill(SEED.ownerFirst);
  await page.locator("#setup-last-name").fill(SEED.ownerLast);
  await page.locator("#setup-workspace-name").fill(SEED.workspaceName);
  await page.getByRole("button", { name: /^continue$/i }).click();

  await expect(page.getByRole("heading", { name: /master password/i })).toBeVisible({
    timeout: 30_000,
  });
  await page.locator("#setup-master-password").fill(masterPassword);
  await page.locator("#setup-repeat-master-password").fill(masterPassword);
  await page.getByRole("button", { name: /^register$/i }).click();

  await expect(page.getByRole("heading", { name: /save your recovery key/i })).toBeVisible({
    timeout: 90_000,
  });
  const finish = page.getByRole("button", { name: /finish setup/i });
  await expect(finish).toBeDisabled();
  const recoveryKey = (await page.locator("p.font-mono").first().innerText()).trim();
  expect(recoveryKey.length).toBeGreaterThan(16);
  await page.getByRole("button", { name: /^copy$/i }).click();
  await expect(finish).toBeEnabled({ timeout: 15_000 });
  await clickAfterToast(page, finish);

  await expect(page).toHaveURL(/\/account\/lock/, { timeout: 90_000 });
  await expect(page.getByRole("heading", { name: /vault is locked/i })).toBeVisible({
    timeout: 30_000,
  });
  await expectNoVaultUnlockSecretsInWebStorage(page);
  await unlockWithMasterPassword(page, masterPassword);
  await expectNoPersistedServerKeyShare(page);
  await expectNoVaultUnlockSecretsInWebStorage(page);
}
