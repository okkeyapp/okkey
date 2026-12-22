import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type BrowserContext, type Page } from "@playwright/test";

import { completeEmailOtpOnPage } from "./auth";
import { markE2eSmtpDeliverable } from "./db";
import { E2E_BASE_URL } from "./env";
import { launchExtensionContext, extensionBuildReady } from "./extension";

/** Keep in sync with apps/extension/src/lib/autofillMessages.ts */
const AUTOFILL_APPLY_FILL = "okkey.autofill.applyFill";
const AUTOFILL_QUERY = "okkey.autofill.query";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(
  here,
  "../../apps/extension/autofill-form-recognition/fixtures",
);
const SHADOW_FIXTURE = path.join(FIXTURES_DIR, "shadow-login.html");

export { extensionBuildReady };

/**
 * Sign in + unlock the Chromium extension against the primary web device.
 * Caller must close `context` and remove `userDataDir`.
 */
export async function unlockExtensionVault(input: {
  trustPage: Page;
  email: string;
  masterPassword: string;
  itemTitle: string;
  webBaseUrl?: string;
}): Promise<{
  context: BrowserContext;
  extensionId: string;
  userDataDir: string;
  popup: Page;
}> {
  const webBaseUrl = input.webBaseUrl ?? E2E_BASE_URL;
  const { context, extensionId, userDataDir } = await launchExtensionContext();
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`).catch(async () => {
    await popup.goto(`chrome-extension://${extensionId}/`);
  });
  await expect(popup).toHaveURL(/chrome-extension:\/\//);

  const welcomeEn = popup.getByRole("heading", { name: /welcome to okkey/i });
  const welcomeRu = popup.getByRole("heading", { name: /добро пожаловать в okkey/i });
  await expect(welcomeEn.or(welcomeRu)).toBeVisible({ timeout: 30_000 });
  if (await welcomeRu.isVisible().catch(() => false)) {
    const lang = popup.getByRole("combobox").first();
    await lang.click();
    await popup.getByRole("option", { name: /english|английский/i }).click();
    await expect(welcomeEn).toBeVisible({ timeout: 15_000 });
  }

  await markE2eSmtpDeliverable();
  await popup.locator("#base-url").fill(webBaseUrl);
  const authPagePromise = context.waitForEvent("page", { timeout: 60_000 });
  await popup.getByRole("button", { name: /^sign in$/i }).click();
  const authPage = await authPagePromise;
  await expect(authPage).toHaveURL(/\/auth\//, { timeout: 60_000 });
  await completeEmailOtpOnPage(authPage, input.email);
  await expect(authPage).toHaveURL(/chrome-extension:\/\/.*auth-callback/, {
    timeout: 90_000,
  });
  await expect(authPage.getByText(/signed in|вы вошли|сессия готова/i).first()).toBeVisible({
    timeout: 60_000,
  });

  const continueBtn = popup.getByRole("button", { name: /^continue$|^продолжить$/i });
  const unlockHeading = popup.getByRole("heading", {
    name: /vault is locked|хранилище закрыто/i,
  });
  const pendingTitle = popup.getByRole("heading", {
    name: /confirm this device|подтвердите это устройство/i,
  });
  const advanceDeadline = Date.now() + 90_000;
  while (Date.now() < advanceDeadline) {
    if (await unlockHeading.isVisible().catch(() => false)) {
      break;
    }
    if (await pendingTitle.isVisible().catch(() => false)) {
      break;
    }
    if (await continueBtn.isVisible().catch(() => false)) {
      await continueBtn.click();
    }
    await popup.waitForTimeout(750);
  }
  await expect(unlockHeading.or(pendingTitle)).toBeVisible({ timeout: 5_000 });

  if (await pendingTitle.isVisible().catch(() => false)) {
    const trust = input.trustPage.getByRole("button", {
      name: /^trust device$|^доверять устройству$/i,
    });
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (await unlockHeading.isVisible().catch(() => false)) {
        break;
      }
      if (await trust.isVisible().catch(() => false)) {
        await trust.click();
      }
      await popup.waitForTimeout(1_500);
    }
  }

  await expect(unlockHeading).toBeVisible({ timeout: 60_000 });
  await popup.locator("#unlock-master-password").fill(input.masterPassword);
  await popup.getByRole("button", { name: /^unlock$|^разблокировать$/i }).click();
  await expect(popup.getByText(input.itemTitle, { exact: false }).first()).toBeVisible({
    timeout: 90_000,
  });

  return { context, extensionId, userDataDir, popup };
}

/** Open-shadow login fixture HTML (submit prevented so fill values stay visible). */
export function readOpenShadowLoginFixture(): string {
  return fs.readFileSync(SHADOW_FIXTURE, "utf8");
}

/** Read an owned autofill HTML fixture by basename (e.g. `nested-form-login.html`). */
export function readAutofillFixture(fileName: string): string {
  const resolved = path.resolve(FIXTURES_DIR, fileName);
  if (!resolved.startsWith(FIXTURES_DIR + path.sep) && resolved !== FIXTURES_DIR) {
    throw new Error(`fixture path escapes fixtures dir: ${fileName}`);
  }
  return fs.readFileSync(resolved, "utf8");
}

/**
 * Serve an autofill fixture on a dedicated loopback origin distinct from
 * the Okkey web app (`E2E_BASE_URL`), so `isOkkeyWebAppOrigin()` stays false and
 * the extension content script attaches normally.
 *
 * When `serveFixturesDir` is true, path basenames under `/` resolve to other
 * files in the fixtures folder (needed for same-origin iframe hosts).
 */
export async function startAutofillFixtureServer(input: {
  fileName: string;
  pathSuffix?: string;
  /** Serve sibling fixture files by basename (iframe host + frame). */
  serveFixturesDir?: boolean;
}): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const html = readAutofillFixture(input.fileName);
  const server = http.createServer((req, res) => {
    if (input.serveFixturesDir) {
      const rawPath = (req.url ?? "/").split("?")[0] ?? "/";
      const base = path.basename(rawPath);
      if (base && base !== "/" && base.endsWith(".html")) {
        try {
          const sibling = readAutofillFixture(base);
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(sibling);
          return;
        } catch {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          res.end("not found");
          return;
        }
      }
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new Error("failed to bind local fixture HTTP server");
  }
  const suffix = input.pathSuffix ?? input.fileName.replace(/\.html$/i, "");
  const url = `http://127.0.0.1:${addr.port}/${suffix}`;
  return {
    url,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/**
 * Serve the open-shadow login fixture on a dedicated loopback origin.
 */
export async function startOpenShadowFixtureServer(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  return startAutofillFixtureServer({
    fileName: "shadow-login.html",
    pathSuffix: "shadow-login",
  });
}

async function applyFillViaServiceWorker(input: {
  context: BrowserContext;
  page: Page;
  itemId: string;
  focus: () => Promise<void>;
}): Promise<void> {
  await input.focus();

  const pageUrl = input.page.url();
  const targets = input.context.serviceWorkers();
  const [serviceWorker] =
    targets.length > 0
      ? targets
      : [await input.context.waitForEvent("serviceworker", { timeout: 30_000 })];

  const deadline = Date.now() + 20_000;
  let lastResult: { ok: boolean; reason?: string; response?: unknown } = {
    ok: false,
    reason: "not-run",
  };
  while (Date.now() < deadline) {
    await input.focus();
    lastResult = await serviceWorker.evaluate(
      async ({ msgType, itemId, matchUrl }) => {
        const chromeApi = (
          globalThis as {
            chrome?: {
              tabs: {
                query: (q: {
                  url?: string;
                }) => Promise<Array<{ id?: number; url?: string }>>;
                sendMessage: (
                  tabId: number,
                  message: { type: string; itemId: string },
                ) => Promise<unknown>;
              };
            };
          }
        ).chrome;
        if (!chromeApi?.tabs) {
          return { ok: false as const, reason: "no-chrome-tabs" };
        }
        const tabs = await chromeApi.tabs.query({});
        const tab =
          tabs.find((candidate) => candidate.url && candidate.url.startsWith(matchUrl)) ??
          tabs.find((candidate) => typeof candidate.id === "number");
        if (!tab?.id) {
          return { ok: false as const, reason: "no-tab" };
        }
        try {
          const response = await chromeApi.tabs.sendMessage(tab.id, {
            type: msgType,
            itemId,
          });
          return { ok: true as const, response };
        } catch (error) {
          return {
            ok: false as const,
            reason: error instanceof Error ? error.message : String(error),
          };
        }
      },
      { msgType: AUTOFILL_APPLY_FILL, itemId: input.itemId, matchUrl: pageUrl },
    );
    if (lastResult.ok) {
      break;
    }
    await input.page.waitForTimeout(300);
  }

  expect(lastResult.ok, `applyFill failed: ${JSON.stringify(lastResult)}`).toBe(true);
}

/**
 * Focus the open-shadow username, then ask the content script to apply a vault fill
 * via the existing `applyFill` runtime message (same path as popup open-and-fill).
 */
export async function applyFillToFocusedShadowLogin(input: {
  context: BrowserContext;
  page: Page;
  itemId: string;
}): Promise<void> {
  const username = input.page.locator("#host").locator("#su");
  await expect(username).toBeVisible({ timeout: 15_000 });
  await applyFillViaServiceWorker({
    context: input.context,
    page: input.page,
    itemId: input.itemId,
    focus: async () => {
      await username.click();
      await expect(username).toBeFocused();
    },
  });
}

/**
 * Focus a light-DOM selector, then apply a vault fill through the content script.
 */
export async function applyFillToFocusedSelector(input: {
  context: BrowserContext;
  page: Page;
  itemId: string;
  focusSelector: string;
}): Promise<void> {
  const target = input.page.locator(input.focusSelector);
  await expect(target).toBeVisible({ timeout: 15_000 });
  await applyFillViaServiceWorker({
    context: input.context,
    page: input.page,
    itemId: input.itemId,
    focus: async () => {
      await target.click();
      await expect(target).toBeFocused();
    },
  });
}

/** Resolve a login item id for the active tab via the extension autofill query. */
export async function queryAutofillLoginItemId(input: {
  popup: Page;
  pageUrl: string;
}): Promise<string> {
  const response = await input.popup.evaluate(
    async ({ msgType, pageUrl }) => {
      const chromeApi = (
        globalThis as {
          chrome?: {
            runtime: {
              sendMessage: (message: {
                type: string;
                pageUrl: string;
              }) => Promise<{
                status?: string;
                suggestions?: Array<{ itemId: string; categoryId?: string }>;
              }>;
            };
          };
        }
      ).chrome;
      return chromeApi?.runtime.sendMessage({ type: msgType, pageUrl });
    },
    { msgType: AUTOFILL_QUERY, pageUrl: input.pageUrl },
  );
  expect(response?.status).toBe("ok");
  const login = (response?.suggestions ?? []).find(
    (row) => !row.categoryId || row.categoryId === "login",
  );
  expect(login?.itemId).toBeTruthy();
  return login!.itemId;
}
