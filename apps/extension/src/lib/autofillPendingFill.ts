/**
 * Same-origin multi-step login memory: after the user picks a credential on step 1
 * (username), remember it briefly so step 2 (password / OTP) can continue on the
 * same tab origin only. Never crosses origins.
 */

import type {
  AutofillPendingFillGetResponse,
  AutofillPendingFillPayload,
} from "./autofillMessages.ts";

export type { AutofillPendingFillGetResponse, AutofillPendingFillPayload };

const PENDING_FILL_TTL_MS = 5 * 60_000;
const PENDING_FILL_SESSION_KEY = "okkey.autofill.pendingFillByTab";

type PendingFillByTab = Record<string, AutofillPendingFillPayload>;

const pendingFillByTab = new Map<number, AutofillPendingFillPayload>();
let pendingFillSessionHydrated = false;
let pendingFillHydratePromise: Promise<void> | null = null;

/** @internal test helper — reset module state between cases. */
export function resetPendingFillStateForTests(): void {
  pendingFillByTab.clear();
  pendingFillSessionHydrated = false;
  pendingFillHydratePromise = null;
}

export function pendingFillOriginFromPageUrl(pageUrl: string): string | null {
  try {
    return new URL(pageUrl).origin;
  } catch {
    return null;
  }
}

export function pendingFillSameOrigin(pendingOrigin: string, pageUrl: string): boolean {
  const next = pendingFillOriginFromPageUrl(pageUrl);
  return Boolean(next && pendingOrigin === next);
}

/** Drop all pending multi-step fills (memory + session) after logout / wipe. */
export async function clearAllPendingFillOffers(): Promise<void> {
  pendingFillByTab.clear();
  pendingFillSessionHydrated = true;
  pendingFillHydratePromise = null;
  try {
    await browser.storage.session.remove(PENDING_FILL_SESSION_KEY);
  } catch {
    /* session storage unavailable */
  }
}

async function hydratePendingFillSession(): Promise<void> {
  if (pendingFillSessionHydrated) {
    return;
  }
  if (!pendingFillHydratePromise) {
    pendingFillHydratePromise = (async () => {
      try {
        const bag = await browser.storage.session.get(PENDING_FILL_SESSION_KEY);
        const raw = bag[PENDING_FILL_SESSION_KEY] as PendingFillByTab | undefined;
        if (!raw || typeof raw !== "object") {
          return;
        }
        const now = Date.now();
        for (const [tabKey, pending] of Object.entries(raw)) {
          const tabId = Number(tabKey);
          if (!Number.isFinite(tabId) || !pending?.itemId || !pending?.origin) {
            continue;
          }
          if (typeof pending.itemId !== "string" || typeof pending.origin !== "string") {
            continue;
          }
          if (now - pending.createdAt > PENDING_FILL_TTL_MS) {
            continue;
          }
          if (pendingFillByTab.has(tabId)) {
            continue;
          }
          pendingFillByTab.set(tabId, {
            itemId: pending.itemId,
            origin: pending.origin,
            pageUrl: typeof pending.pageUrl === "string" ? pending.pageUrl : pending.origin,
            createdAt: pending.createdAt,
          });
        }
      } catch {
        /* session storage unavailable */
      } finally {
        pendingFillSessionHydrated = true;
      }
    })();
  }
  await pendingFillHydratePromise;
}

async function persistPendingFillSession(): Promise<void> {
  const record: PendingFillByTab = {};
  for (const [tabId, pending] of pendingFillByTab) {
    record[String(tabId)] = pending;
  }
  try {
    await browser.storage.session.set({ [PENDING_FILL_SESSION_KEY]: record });
  } catch {
    /* ignore */
  }
}

function isPendingFillFresh(pending: AutofillPendingFillPayload): boolean {
  return Date.now() - pending.createdAt <= PENDING_FILL_TTL_MS;
}

export async function setPendingFillOffer(
  tabId: number,
  input: { itemId: string; pageUrl: string },
): Promise<void> {
  const origin = pendingFillOriginFromPageUrl(input.pageUrl);
  if (!origin || !input.itemId.trim()) {
    return;
  }
  await hydratePendingFillSession();
  pendingFillByTab.set(tabId, {
    itemId: input.itemId.trim(),
    origin,
    pageUrl: input.pageUrl,
    createdAt: Date.now(),
  });
  await persistPendingFillSession();
}

/**
 * Return a pending fill only when it is fresh and matches `pageUrl`'s origin.
 * Mismatched origin clears the staged credential (never continues cross-origin).
 */
export async function getPendingFillOffer(
  tabId: number,
  pageUrl: string,
): Promise<AutofillPendingFillGetResponse> {
  await hydratePendingFillSession();
  const pending = pendingFillByTab.get(tabId);
  if (!pending || !isPendingFillFresh(pending)) {
    if (pending) {
      pendingFillByTab.delete(tabId);
      await persistPendingFillSession();
    }
    return { status: "none" };
  }
  if (!pendingFillSameOrigin(pending.origin, pageUrl)) {
    pendingFillByTab.delete(tabId);
    await persistPendingFillSession();
    return { status: "none" };
  }
  return { status: "ok", pending };
}

export async function clearPendingFillOffer(tabId: number): Promise<void> {
  await hydratePendingFillSession();
  if (!pendingFillByTab.delete(tabId)) {
    return;
  }
  await persistPendingFillSession();
}

export function wirePendingFillTabCleanup(): void {
  browser.tabs.onRemoved.addListener((tabId) => {
    if (!pendingFillByTab.has(tabId)) {
      return;
    }
    pendingFillByTab.delete(tabId);
    void persistPendingFillSession();
  });
}
