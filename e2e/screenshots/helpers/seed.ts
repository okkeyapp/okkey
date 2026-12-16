import { expect, type Page } from "@playwright/test";

import { gotoItemsUnlocked, gotoUnlocked } from "../../helpers/auth";
import { markE2eSmtpDeliverable } from "../../helpers/db";
import { E2E_MASTER_PASSWORD } from "../../helpers/env";
import { createLoginItem, dismissOpenItemDialog } from "../../helpers/items";
import { dismissToasts, prepareCleanScreenshot } from "./cleanUi";

/** Fictional demo content only — no real company names or demo credentials on screen. */
export const SEED = {
  ownerEmail: "owner@example.com",
  ownerFirst: "Alex",
  ownerLast: "Rivera",
  workspaceName: "Northwind Lab",
  folders: ["Work", "Personal"],
  items: [
    {
      title: "Example mail",
      login: "alex@example.com",
      password: "••••••••••••",
      url: "https://mail.example.com",
    },
    {
      title: "Docs portal",
      login: "alex.rivera",
      password: "••••••••••••",
      url: "https://docs.example.com",
    },
    {
      title: "Status board",
      login: "status-bot",
      password: "••••••••••••",
      url: "https://status.example.com",
    },
  ],
  sharedVaultName: "Team vault",
  capsuleName: "One-time note",
  capsuleText: "Meeting room Wi-Fi for guests — ask the host if you need a new link.",
  inviteEmails: ["sam.lee@example.com", "jordan.kim@example.com"],
} as const;

/**
 * Visible passwords would leak into README frames. Use a real vault password that
 * is never shown (list view hides secrets); the create form is closed before shots.
 */
const VAULT_ITEM_PASSWORD = "Fictional-Vault-Secret-9x2q";

export async function seedFolders(page: Page): Promise<void> {
  await gotoUnlocked(page, "/items?popup=folders", E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: /^add folder$/i })).toBeVisible({
    timeout: 30_000,
  });

  for (const name of SEED.folders) {
    await dialog.getByRole("button", { name: /^add folder$/i }).click();
    const input = dialog.locator("input").last();
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(name);
    await input.press("Enter");
    await expect(dialog.getByText(name, { exact: true }).first()).toBeVisible({ timeout: 10_000 });
  }

  await dialog.getByRole("button", { name: /^save$/i }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await dismissToasts(page);
}

export async function seedLoginItems(page: Page): Promise<void> {
  await gotoItemsUnlocked(page, E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);
  await dismissOpenItemDialog(page);

  for (const item of SEED.items) {
    await createLoginItem(page, {
      title: item.title,
      login: item.login,
      password: VAULT_ITEM_PASSWORD,
      url: item.url,
    });
    await dismissToasts(page);
  }
}

export async function seedSharedVault(page: Page): Promise<void> {
  await gotoUnlocked(page, "/settings/vaults?popup=newVault", E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /create vault/i })).toBeVisible({
    timeout: 30_000,
  });
  await dialog.getByPlaceholder(/^name$/i).fill(SEED.sharedVaultName);
  await dialog.getByRole("button", { name: /^save$/i }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await expect(page.getByText(SEED.sharedVaultName, { exact: false }).first()).toBeVisible({
    timeout: 30_000,
  });
  await dismissToasts(page);
}

export async function seedPendingInvites(page: Page): Promise<void> {
  // So invites are not stuck on "Pending delivery" / mail-inactive banners in frames.
  await markE2eSmtpDeliverable();
  await gotoUnlocked(page, "/settings/members?popup=inviteMembers", E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /invite members/i })).toBeVisible({
    timeout: 30_000,
  });

  // Email mode keeps fictional addresses visible on the members list (link mode has no emails).
  await dialog.getByTestId("invite-mode-email").click();

  const emailInputs = dialog.getByPlaceholder(/enter member email/i);
  await expect(emailInputs.first()).toBeVisible({ timeout: 10_000 });
  await emailInputs.first().fill(SEED.inviteEmails[0]!);
  await dialog.getByRole("button", { name: /^add more$/i }).click();
  await expect(emailInputs).toHaveCount(2, { timeout: 10_000 });
  await emailInputs.nth(1).fill(SEED.inviteEmails[1]!);

  await dialog.getByRole("button", { name: /send invitations/i }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await dismissToasts(page);
}

export async function enableCapsuleForceMaxViews(page: Page, maxViews = 3): Promise<void> {
  await gotoUnlocked(page, "/settings/capsules", E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);

  const input = page.locator("#capsule-force-max-views");
  await expect(input).toBeVisible({ timeout: 30_000 });
  await input.fill(String(maxViews));
  await input.blur();
  await dismissToasts(page);
  await page.waitForTimeout(500);
}

export async function createCapsuleWithViews(page: Page): Promise<string> {
  await gotoUnlocked(page, "/capsules?popup=newCapsule", E2E_MASTER_PASSWORD);
  await prepareCleanScreenshot(page);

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

  return "open";
}

export async function saveCapsuleAndReadPublicUrl(page: Page): Promise<string> {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^save$/i }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await dismissToasts(page);

  const link = await page.evaluate(async () => navigator.clipboard.readText());
  expect(link).toMatch(/\/capsule\//);
  expect(link).toMatch(/#key=/);
  return link.trim();
}
