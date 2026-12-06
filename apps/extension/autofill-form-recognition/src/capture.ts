/**
 * Playwright capture → local gitignored cache (HTML + screenshot + snapshots).
 * Never commit cache contents. No captcha bypass, no account logins, no bot-wall bypass.
 *
 * By default this writes cache only and does not rewrite annotator-A labels.
 * Annotator B is left as an empty stub for independent human labeling.
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { ensureAnnotatorBStub, writeAnnotation } from "./annotations.ts";
import { CACHE_DIR, CAPTURE_STATUS_FILE, pageCacheDir, annotatorPath } from "./paths.ts";
import { loadCorpusSites, pageIdForSite } from "./sites.ts";
import { inferPageKind } from "./semanticAnnotate.ts";
import type { CaptureStatusEntry, CorpusSite, InterfaceLang } from "./types.ts";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const BLOCK_STATUSES = new Set([400, 401, 403, 418, 429, 439, 498, 503]);

export type CaptureOptions = {
  limit?: number;
  domains?: string[];
  /** When set, only capture these pageIds (same corpus URLs; no site substitution). */
  pageIds?: string[];
  timeoutMs?: number;
  /** When true, skip domains whose notes/http_status already mark bot-block. */
  skipKnownBlocked?: boolean;
  /**
   * When true (default), never overwrite existing annotator-a.json.
   * Cache (HTML/screenshot/snapshots) is always written on a successful render.
   */
  preserveAnnotatorA?: boolean;
  /**
   * When true (default), force annotator-b.json to an empty stub for human labeling.
   * Synthetic fixture pages are never rewritten.
   */
  resetAnnotatorB?: boolean;
  /** Launch Chromium headed (requires a display / xvfb). Default false. */
  headed?: boolean;
  /**
   * Allow TLS certificate errors inside the capture browser context only
   * (for known CERT_AUTHORITY_INVALID corpus URLs). Default false.
   */
  ignoreHTTPSErrors?: boolean;
  /** Poll for at least one visible fillable input before screenshot (ms). Default 0. */
  waitForVisibleInputsMs?: number;
  /**
   * When true, merge this run's results into the existing capture-status.json
   * by pageId (preserves statuses for pages not in this run).
   */
  mergeCaptureStatus?: boolean;
};

function isKnownBlocked(site: CorpusSite): boolean {
  if (site.notes.includes("bot-block") || site.notes.includes("timeout")) {
    return true;
  }
  const status = site.httpStatus;
  if (status === "timeout" || status === "000") {
    return true;
  }
  const code = Number(status);
  return Number.isFinite(code) && BLOCK_STATUSES.has(code);
}

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    try {
      return await import("@playwright/test");
    } catch (error) {
      throw new Error(
        `Playwright is required for capture. Install via the e2e workspace (yarn --cwd e2e install && yarn --cwd e2e install:browsers). ${error}`,
      );
    }
  }
}

type InPageSnapshot = {
  selector: string;
  formSelector: string | null;
  hints: {
    type: string;
    name?: string;
    id?: string;
    autocomplete?: string;
    placeholder?: string;
    ariaLabel?: string;
    labelText?: string;
    inputMode?: string;
    maxLength?: number;
    role?: string;
  };
  visible: boolean;
};

const CONSENT_SELECTORS = [
  "#onetrust-accept-btn-handler",
  "button#accept-cookie",
  "button[aria-label*='Accept' i]",
  "button[aria-label*='Agree' i]",
  "button[aria-label*='Принять' i]",
  "button:has-text('Accept all')",
  "button:has-text('Accept All')",
  "button:has-text('Accept cookies')",
  "button:has-text('I agree')",
  "button:has-text('Got it')",
  "button:has-text('Allow all')",
  "button:has-text('Allow All')",
  "button:has-text('Принять')",
  "button:has-text('Принять все')",
  "button:has-text('Согласен')",
  "button:has-text('Согласна')",
  "[data-testid='cookie-policy-dialog-accept-button']",
];

const LOGIN_LINK_SELECTORS = [
  "a[href*='login' i]",
  "a[href*='signin' i]",
  "a[href*='sign-in' i]",
  "a[href*='auth' i]",
  "a:has-text('Sign in')",
  "a:has-text('Log in')",
  "a:has-text('Log In')",
  "a:has-text('Login')",
  "a:has-text('Войти')",
  "button:has-text('Sign in')",
  "button:has-text('Log in')",
  "button:has-text('Войти')",
];

function looksLikeAntiBot(title: string, bodyText: string): boolean {
  return /captcha|access denied|attention required|cf-browser-verification|bot detection|проверить.*робот|just a moment|enable javascript and cookies/i.test(
    `${title}\n${bodyText}`,
  );
}

async function dismissConsentBanners(page: {
  locator: (selector: string) => {
    first: () => {
      isVisible: (opts: { timeout: number }) => Promise<boolean>;
      click: (opts: { timeout: number; force?: boolean }) => Promise<void>;
    };
  };
}): Promise<string | undefined> {
  for (const selector of CONSENT_SELECTORS) {
    try {
      const target = page.locator(selector).first();
      if (await target.isVisible({ timeout: 400 })) {
        await target.click({ timeout: 1500, force: true });
        return selector;
      }
    } catch {
      // Try the next consent control.
    }
  }
  return undefined;
}

async function followLoginEntryPoint(page: {
  url: () => string;
  locator: (selector: string) => {
    first: () => {
      isVisible: (opts: { timeout: number }) => Promise<boolean>;
      click: (opts: { timeout: number }) => Promise<void>;
    };
  };
  waitForLoadState: (state: "domcontentloaded" | "networkidle", opts?: { timeout: number }) => Promise<void>;
  waitForTimeout: (ms: number) => Promise<void>;
}): Promise<string | undefined> {
  const before = page.url();
  // Already on a login-ish URL — do not navigate away.
  if (/login|signin|sign-in|auth|session|account/i.test(before)) {
    return undefined;
  }
  for (const selector of LOGIN_LINK_SELECTORS) {
    try {
      const target = page.locator(selector).first();
      if (!(await target.isVisible({ timeout: 400 }))) {
        continue;
      }
      await target.click({ timeout: 2000 });
      await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => undefined);
      await page.waitForTimeout(800);
      const after = page.url();
      if (after !== before) {
        return selector;
      }
      // Same URL but maybe a modal opened — still count as attempted entry.
      return `${selector} (same-url)`;
    } catch {
      // Try next candidate.
    }
  }
  return undefined;
}

const SNAPSHOT_EVAL = () => {
  const cssEscape = (value: string) => {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
      return CSS.escape(value);
    }
    return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
  };
  const attrEscape = (value: string): string =>
    // Escape backslashes first, then double quotes, for safe HTML attribute selectors.
    value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const selectorFor = (el: HTMLInputElement): string => {
    if (el.id) {
      return `#${cssEscape(el.id)}`;
    }
    const name = el.getAttribute("name");
    const type = (el.type || "text").toLowerCase();
    if (name) {
      return `input[type="${attrEscape(type)}"][name="${attrEscape(name)}"]`;
    }
    const all = Array.from(document.querySelectorAll("input"));
    return `input:nth-of-type(${all.indexOf(el) + 1})`;
  };
  /**
   * Effectively visible for corpus labeling (keep in sync with visibility.ts).
   * Checks ancestor display/visibility/opacity and overflow clipping. Does NOT
   * treat sibling overlays (cookie banners) as hiding the field.
   */
  const isVisible = (el: HTMLInputElement): boolean => {
    if (el.disabled || el.type === "hidden") {
      return false;
    }
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
      return false;
    }
    let parent: Element | null = el.parentElement;
    while (parent) {
      const parentStyle = window.getComputedStyle(parent);
      if (
        parentStyle.display === "none" ||
        parentStyle.visibility === "hidden" ||
        parentStyle.opacity === "0" ||
        parentStyle.contentVisibility === "hidden"
      ) {
        return false;
      }
      parent = parent.parentElement;
    }
    const withCheck = el as HTMLInputElement & {
      checkVisibility?: (options?: {
        checkOpacity?: boolean;
        checkVisibilityCSS?: boolean;
        contentVisibilityAuto?: boolean;
      }) => boolean;
    };
    if (typeof withCheck.checkVisibility === "function") {
      if (
        !withCheck.checkVisibility({
          checkOpacity: true,
          checkVisibilityCSS: true,
          contentVisibilityAuto: true,
        })
      ) {
        return false;
      }
    }
    const rects = el.getClientRects();
    if (!rects.length) {
      return false;
    }
    // Off-screen traps (e.g. left:-9999px) are not fillable.
    const rect = rects[0]!;
    if (rect.width < 2 || rect.height < 2) {
      return false;
    }
    if (rect.right < 0 || rect.bottom < 0 || rect.left > window.innerWidth || rect.top > window.innerHeight) {
      return false;
    }
    // Identifier-first password fields are often clipped by an overflow:hidden step
    // container while still reporting a non-zero client rect.
    parent = el.parentElement;
    while (parent && parent !== document.documentElement) {
      const parentStyle = window.getComputedStyle(parent);
      const ox = parentStyle.overflowX || parentStyle.overflow;
      const oy = parentStyle.overflowY || parentStyle.overflow;
      const clips =
        ox === "hidden" ||
        ox === "clip" ||
        oy === "hidden" ||
        oy === "clip" ||
        parentStyle.overflow === "hidden" ||
        parentStyle.overflow === "clip" ||
        parentStyle.contentVisibility === "hidden";
      if (clips) {
        const parentRect = parent.getBoundingClientRect();
        if (
          rect.bottom <= parentRect.top ||
          rect.top >= parentRect.bottom ||
          rect.right <= parentRect.left ||
          rect.left >= parentRect.right
        ) {
          return false;
        }
      }
      parent = parent.parentElement;
    }
    return true;
  };
  const labelText = (el: HTMLInputElement): string => {
    const parts: string[] = [];
    if (el.labels) {
      for (const label of Array.from(el.labels)) {
        parts.push(label.textContent ?? "");
      }
    }
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        parts.push(document.getElementById(id)?.textContent ?? "");
      }
    }
    return parts.join(" ").trim();
  };

  const walk = (root: ParentNode, out: InPageSnapshot[]) => {
    const inputs = Array.from((root as Document | ShadowRoot).querySelectorAll?.("input") ?? []);
    for (const node of inputs) {
      if (!(node instanceof HTMLInputElement)) {
        continue;
      }
      const form = node.form;
      out.push({
        selector: selectorFor(node),
        formSelector: form ? (form.id ? `form#${cssEscape(form.id)}` : "form") : null,
        visible: isVisible(node),
        hints: {
          type: node.type,
          name: node.name || undefined,
          id: node.id || undefined,
          autocomplete: node.getAttribute("autocomplete") || undefined,
          placeholder: node.placeholder || undefined,
          ariaLabel: node.getAttribute("aria-label") || undefined,
          labelText: labelText(node) || undefined,
          inputMode: node.inputMode || undefined,
          maxLength: node.maxLength > 0 ? node.maxLength : undefined,
          role: node.getAttribute("role") || undefined,
        },
      });
    }
    const hosts = Array.from((root as Document | ShadowRoot).querySelectorAll?.("*") ?? []);
    for (const host of hosts) {
      if (host instanceof Element && host.shadowRoot) {
        walk(host.shadowRoot, out);
      }
    }
  };
  const out: InPageSnapshot[] = [];
  walk(document, out);
  return out;
};

function maybeResetAnnotatorB(
  pageId: string,
  site: CorpusSite,
  resetAnnotatorB: boolean,
): void {
  if (!resetAnnotatorB || pageId.startsWith("fixture-")) {
    return;
  }
  // Always overwrite machine B with an empty stub for human labeling.
  writeAnnotation({
    schemaVersion: 1,
    pageId,
    url: site.url,
    lang: site.lang,
    annotator: "B",
    status: "empty",
    pageKind: inferPageKind(site.formTypes, site.url),
    forms: [],
    notes: "Reserved for independent human annotator B (blind labeling).",
  });
}

function recordBlockedStatusOnly(
  pageId: string,
  site: CorpusSite,
  detail: string,
  options: { preserveAnnotatorA: boolean; resetAnnotatorB: boolean },
): void {
  maybeResetAnnotatorB(pageId, site, options.resetAnnotatorB);
  if (options.preserveAnnotatorA && existsSync(annotatorPath(pageId, "A"))) {
    return;
  }
  // Only create a minimal A stub when none exists yet.
  if (!existsSync(annotatorPath(pageId, "A"))) {
    writeAnnotation({
      schemaVersion: 1,
      pageId,
      url: site.url,
      lang: site.lang,
      annotator: "A",
      status: "blocked",
      pageKind: inferPageKind(site.formTypes, site.url),
      forms: [],
      notes: detail,
    });
  }
}

async function gotoWithDnsRetry(
  page: { goto: (url: string, opts: { waitUntil: "domcontentloaded"; timeout: number }) => Promise<unknown> },
  url: string,
  timeoutMs: number,
): Promise<unknown> {
  try {
    return await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/ERR_NAME_NOT_RESOLVED/i.test(message)) {
      throw error;
    }
    // One DNS retry only; never substitute another URL.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  }
}

async function waitForVisibleInputs(
  page: { evaluate: (fn: () => InPageSnapshot[]) => Promise<InPageSnapshot[]>; waitForTimeout: (ms: number) => Promise<void> },
  budgetMs: number,
): Promise<InPageSnapshot[]> {
  const deadline = Date.now() + Math.max(0, budgetMs);
  let snapshots = (await page.evaluate(SNAPSHOT_EVAL)) as InPageSnapshot[];
  while (Date.now() < deadline) {
    if (snapshots.some((snap) => snap.visible)) {
      return snapshots;
    }
    await page.waitForTimeout(750);
    snapshots = (await page.evaluate(SNAPSHOT_EVAL)) as InPageSnapshot[];
  }
  return snapshots;
}

export async function captureSite(
  site: CorpusSite,
  options?: {
    timeoutMs?: number;
    preserveAnnotatorA?: boolean;
    resetAnnotatorB?: boolean;
    headed?: boolean;
    ignoreHTTPSErrors?: boolean;
    waitForVisibleInputsMs?: number;
  },
): Promise<CaptureStatusEntry> {
  const pageId = pageIdForSite(site);
  const timeoutMs = options?.timeoutMs ?? 25_000;
  const preserveAnnotatorA = options?.preserveAnnotatorA !== false;
  const resetAnnotatorB = options?.resetAnnotatorB !== false;
  const headed = Boolean(options?.headed);
  const ignoreHTTPSErrors = Boolean(options?.ignoreHTTPSErrors);
  const waitForVisibleInputsMs = options?.waitForVisibleInputsMs ?? 0;
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({
    headless: !headed,
    args: headed ? ["--disable-blink-features=AutomationControlled"] : undefined,
  });
  const context = await browser.newContext({
    userAgent: USER_AGENT,
    locale: site.lang === "RU" ? "ru-RU" : "en-US",
    viewport: { width: 1280, height: 720 },
    ignoreHTTPSErrors,
  });
  const page = await context.newPage();
  let entry: CaptureStatusEntry = {
    pageId,
    domain: site.domain,
    url: site.url,
    lang: site.lang,
    status: "error",
  };

  try {
    const response = (await gotoWithDnsRetry(page, site.url, timeoutMs)) as
      | { status?: () => number }
      | null
      | undefined;
    const httpStatus = response?.status?.();
    entry.httpStatus = httpStatus;
    if (httpStatus && BLOCK_STATUSES.has(httpStatus)) {
      entry.status = "blocked";
      entry.detail = `HTTP ${httpStatus}`;
      recordBlockedStatusOnly(pageId, site, entry.detail, { preserveAnnotatorA, resetAnnotatorB });
      return entry;
    }

    // Wait for a real rendered paint / network settle; never submit credentials.
    await page.waitForLoadState("networkidle", { timeout: Math.min(timeoutMs, 15_000) }).catch(() => undefined);
    await page.waitForTimeout(1500);

    const consent = await dismissConsentBanners(page);
    if (consent) {
      await page.waitForTimeout(700);
      await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => undefined);
    }

    const loginClick = await followLoginEntryPoint(page);
    if (loginClick) {
      await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
      await page.waitForTimeout(1200);
      // Consent may reappear on the login route.
      await dismissConsentBanners(page);
    }

    const title = await page.title();
    const bodyText = (await page.locator("body").innerText().catch(() => "")).slice(0, 800);
    if (looksLikeAntiBot(title, bodyText)) {
      entry.status = "blocked";
      entry.detail = "anti-bot interstitial";
      recordBlockedStatusOnly(pageId, site, entry.detail, { preserveAnnotatorA, resetAnnotatorB });
      return entry;
    }

    const snapshots = await waitForVisibleInputs(page, waitForVisibleInputsMs);
    const html = await page.content();
    const dir = pageCacheDir(pageId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "page.html"), html, "utf8");
    writeFileSync(path.join(dir, "snapshots.json"), `${JSON.stringify(snapshots, null, 2)}\n`, "utf8");
    await page.screenshot({ path: path.join(dir, "screenshot.png"), fullPage: true });

    const visibleCount = snapshots.filter((snap) => snap.visible).length;
    writeFileSync(
      path.join(dir, "meta.json"),
      `${JSON.stringify(
        {
          pageId,
          url: site.url,
          finalUrl: page.url(),
          lang: site.lang,
          httpStatus,
          capturedAt: new Date().toISOString(),
          title,
          inputCount: snapshots.length,
          visibleInputCount: visibleCount,
          consentDismissed: consent ?? null,
          loginEntryClick: loginClick ?? null,
          headed,
          ignoreHTTPSErrors,
          screenshot: "screenshot.png",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    // Preserve existing annotator A; never draft A from hints during reshoot.
    if (!preserveAnnotatorA && !existsSync(annotatorPath(pageId, "A"))) {
      ensureAnnotatorBStub(pageId, site.url, site.lang as InterfaceLang);
    }
    maybeResetAnnotatorB(pageId, site, resetAnnotatorB);
    if (!existsSync(annotatorPath(pageId, "B"))) {
      ensureAnnotatorBStub(pageId, site.url, site.lang as InterfaceLang);
    }

    entry.status = "captured";
    entry.cachedAt = new Date().toISOString();
    entry.detail = `inputs=${snapshots.length} visible=${visibleCount} headed=${headed}${consent ? ` consent=${consent}` : ""}${loginClick ? ` loginClick=${loginClick}` : ""}`;
    return entry;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/Timeout/i.test(message)) {
      entry.status = "timeout";
    } else {
      entry.status = "error";
    }
    entry.detail = message.slice(0, 300);
    recordBlockedStatusOnly(
      pageId,
      site,
      entry.detail,
      { preserveAnnotatorA, resetAnnotatorB },
    );
    return entry;
  } finally {
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

export type CaptureCorpusOptions = CaptureOptions & {
  /** Parallel Playwright sessions (default 4). */
  concurrency?: number;
};

export async function captureCorpus(options: CaptureCorpusOptions = {}): Promise<CaptureStatusEntry[]> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const sites = loadCorpusSites();
  const pageIdFilter = options.pageIds?.length ? new Set(options.pageIds) : null;
  const selected = sites.filter((site) => {
    if (pageIdFilter) {
      return pageIdFilter.has(pageIdForSite(site));
    }
    if (options.domains?.length) {
      return options.domains.includes(site.domain);
    }
    return true;
  });
  const limited = typeof options.limit === "number" ? selected.slice(0, options.limit) : selected;
  const results: CaptureStatusEntry[] = [];
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const preserveAnnotatorA = options.preserveAnnotatorA !== false;
  const resetAnnotatorB = options.resetAnnotatorB !== false;
  // When retrying a specific pageId set, do not skip "known blocked" CSV rows.
  const skipKnownBlocked = pageIdFilter ? false : options.skipKnownBlocked !== false;

  const queue = [...limited];
  const workers = Array.from({ length: concurrency }, async () => {
    while (queue.length > 0) {
      const site = queue.shift();
      if (!site) {
        return;
      }
      if (skipKnownBlocked && isKnownBlocked(site)) {
        const pageId = pageIdForSite(site);
        const entry: CaptureStatusEntry = {
          pageId,
          domain: site.domain,
          url: site.url,
          lang: site.lang,
          status: "skipped",
          httpStatus: site.httpStatus,
          detail: "known bot-block/timeout from corpus notes",
        };
        recordBlockedStatusOnly(pageId, site, entry.detail ?? "skipped", {
          preserveAnnotatorA,
          resetAnnotatorB,
        });
        results.push(entry);
        console.log(`skip ${site.domain}: ${entry.detail}`);
        continue;
      }
      console.log(`capture ${site.domain} …`);
      const entry = await captureSite(site, {
        timeoutMs: options.timeoutMs,
        preserveAnnotatorA,
        resetAnnotatorB,
        headed: options.headed,
        ignoreHTTPSErrors: options.ignoreHTTPSErrors,
        waitForVisibleInputsMs: options.waitForVisibleInputsMs,
      });
      results.push(entry);
      console.log(`  → ${site.domain}: ${entry.status}${entry.detail ? ` (${entry.detail})` : ""}`);
    }
  });
  await Promise.all(workers);

  results.sort((a, b) => a.domain.localeCompare(b.domain));

  if (options.mergeCaptureStatus) {
    const previous = readCaptureStatus();
    const byId = new Map(previous.map((row) => [row.pageId, row]));
    for (const row of results) {
      byId.set(row.pageId, row);
    }
    const merged = [...byId.values()].sort((a, b) => a.domain.localeCompare(b.domain));
    writeFileSync(CAPTURE_STATUS_FILE, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
    return merged;
  }

  writeFileSync(CAPTURE_STATUS_FILE, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  return results;
}

export function readCaptureStatus(): CaptureStatusEntry[] {
  if (!existsSync(CAPTURE_STATUS_FILE)) {
    return [];
  }
  return JSON.parse(readFileSync(CAPTURE_STATUS_FILE, "utf8")) as CaptureStatusEntry[];
}

/**
 * Empty B template for the blind labeling pack.
 * pageKind is left blank for the human annotator to fill (do not pre-fill "login").
 */
export function emptyHumanAnnotatorB(pageId: string, url: string, lang: InterfaceLang) {
  return {
    schemaVersion: 1 as const,
    pageId,
    url,
    lang,
    annotator: "B" as const,
    status: "empty" as const,
    pageKind: "" as const,
    forms: [] as [],
    notes: "Reserved for independent human annotator B (blind labeling). Fill pageKind and forms from the screenshot.",
  };
}
