import type {
  AutofillPendingSaveGetResponse,
  AutofillPendingSavePayload,
} from "./autofillMessages.ts";
import { normalizeSaveUrl } from "./autofillSaveUrls.ts";

/**
 * An unanswered offer must outlive slow redirects, multi-step flows and SW restarts,
 * so it is kept well beyond a single page load (cleared only on explicit answer / tab close).
 */
export const PENDING_SAVE_TTL_MS = 15 * 60_000;
const PENDING_SAVE_SESSION_KEY = "okkey.autofill.pendingSaveByTab";

type PendingSaveByTab = Record<string, AutofillPendingSavePayload>;

const pendingSaveByTab = new Map<number, AutofillPendingSavePayload>();
let pendingSaveSessionHydrated = false;
/** In-flight hydrate — concurrent get/set must await the same promise (SW cold start). */
let pendingSaveHydratePromise: Promise<void> | null = null;

/** @internal test helper — reset module state between cases. */
export function resetPendingSaveStateForTests(): void {
  pendingSaveByTab.clear();
  pendingSaveSessionHydrated = false;
  pendingSaveHydratePromise = null;
  pendingSavePersistChain = Promise.resolve();
}

/** Drop all pending save offers (memory + session storage) after logout / wipe. */
export async function clearAllPendingSaveOffers(): Promise<void> {
  pendingSaveByTab.clear();
  pendingSaveSessionHydrated = true;
  pendingSaveHydratePromise = null;
  try {
    await browser.storage.session.remove(PENDING_SAVE_SESSION_KEY);
  } catch {
    /* session storage unavailable */
  }
}

async function hydratePendingSaveSession(): Promise<void> {
  if (pendingSaveSessionHydrated) {
    return;
  }
  if (!pendingSaveHydratePromise) {
    pendingSaveHydratePromise = (async () => {
      try {
        const bag = await browser.storage.session.get(PENDING_SAVE_SESSION_KEY);
        const raw = bag[PENDING_SAVE_SESSION_KEY] as PendingSaveByTab | undefined;
        if (!raw || typeof raw !== "object") {
          return;
        }
        const now = Date.now();
        for (const [tabKey, pending] of Object.entries(raw)) {
          const tabId = Number(tabKey);
          if (!Number.isFinite(tabId) || !pending?.captureUrl) {
            continue;
          }
          if (typeof pending.username !== "string" || typeof pending.password !== "string") {
            continue;
          }
          // Passwordless OAuth / linked-account offers are allowed; bare empty password is not.
          if (
            !pending.password &&
            !pending.oauthDetected &&
            !pending.linkedAccountItemId
          ) {
            continue;
          }
          if (now - pending.createdAt > PENDING_SAVE_TTL_MS) {
            continue;
          }
          // Do not clobber a fresher in-memory stage that won the race with storage.get.
          if (pendingSaveByTab.has(tabId)) {
            continue;
          }
          pendingSaveByTab.set(tabId, {
            ...pending,
            websiteUrl: pending.websiteUrl || pending.captureUrl,
          });
        }
      } catch {
        /* session storage unavailable */
      } finally {
        pendingSaveSessionHydrated = true;
      }
    })();
  }
  await pendingSaveHydratePromise;
}

/** Serialize writes so an older snapshot can never land after a newer one. */
let pendingSavePersistChain: Promise<void> = Promise.resolve();

function persistPendingSaveSession(): Promise<void> {
  const run = async (): Promise<void> => {
    const record: PendingSaveByTab = {};
    for (const [tabId, pending] of pendingSaveByTab) {
      record[String(tabId)] = pending;
    }
    try {
      await browser.storage.session.set({ [PENDING_SAVE_SESSION_KEY]: record });
    } catch {
      /* ignore */
    }
  };
  pendingSavePersistChain = pendingSavePersistChain.then(run, run);
  return pendingSavePersistChain;
}

function isPendingSaveFresh(pending: AutofillPendingSavePayload): boolean {
  return Date.now() - pending.createdAt <= PENDING_SAVE_TTL_MS;
}

function isPendingSaveDismissed(pending: AutofillPendingSavePayload): boolean {
  return Boolean(pending.dismissed || pending.interacted);
}

export async function setPendingSaveOffer(
  tabId: number,
  input: {
    username: string;
    password: string;
    captureUrl: string;
    websiteUrl: string;
    formType?: string;
    oauthDetected?: boolean;
    oauthProviderHint?: string;
    linkedAccountItemId?: string;
  },
): Promise<void> {
  await hydratePendingSaveSession();
  const prev = pendingSaveByTab.get(tabId);
  const sameCreds =
    prev &&
    prev.username === input.username &&
    prev.password === input.password &&
    normalizeSaveUrl(prev.captureUrl) === normalizeSaveUrl(input.captureUrl) &&
    Boolean(prev.oauthDetected) === Boolean(input.oauthDetected) &&
    (prev.oauthProviderHint ?? "") === (input.oauthProviderHint ?? "") &&
    (prev.linkedAccountItemId ?? "") === (input.linkedAccountItemId ?? "");
  // Fresh stage always clears dismiss — user submitted creds again.
  pendingSaveByTab.set(tabId, {
    username: input.username,
    password: input.password,
    captureUrl: input.captureUrl,
    websiteUrl: input.websiteUrl || input.captureUrl,
    formType: input.formType,
    ...(input.oauthDetected ? { oauthDetected: true } : {}),
    ...(input.oauthProviderHint ? { oauthProviderHint: input.oauthProviderHint } : {}),
    ...(input.linkedAccountItemId ? { linkedAccountItemId: input.linkedAccountItemId } : {}),
    createdAt: sameCreds && prev ? prev.createdAt : Date.now(),
    dismissed: false,
    interacted: false,
    // Keep offeredKey so redirect restore can dedupe a second identical offer query.
    ...(sameCreds && prev?.offeredKey ? { offeredKey: prev.offeredKey } : {}),
  });
  await persistPendingSaveSession();
}

export async function getPendingSaveOffer(tabId: number): Promise<AutofillPendingSaveGetResponse> {
  await hydratePendingSaveSession();
  const pending = pendingSaveByTab.get(tabId);
  if (!pending || !isPendingSaveFresh(pending)) {
    if (pending) {
      pendingSaveByTab.delete(tabId);
      await persistPendingSaveSession();
    }
    return { status: "none" };
  }
  // Dismissed offers stay in the map briefly so restore can see the flag, then drop.
  if (isPendingSaveDismissed(pending)) {
    pendingSaveByTab.delete(tabId);
    await persistPendingSaveSession();
    return { status: "none" };
  }
  return { status: "ok", pending };
}

export async function clearPendingSaveOffer(tabId: number): Promise<void> {
  await hydratePendingSaveSession();
  if (!pendingSaveByTab.delete(tabId)) {
    return;
  }
  await persistPendingSaveSession();
}

/**
 * Explicit dismiss (save-prompt X). Survives in-flight navigations better than a bare clear
 * when the content script is torn down mid-message — still prefer clearPendingSaveOffer.
 */
export async function markPendingSaveDismissed(tabId: number): Promise<void> {
  await hydratePendingSaveSession();
  const pending = pendingSaveByTab.get(tabId);
  if (!pending || !isPendingSaveFresh(pending)) {
    if (pending) {
      pendingSaveByTab.delete(tabId);
      await persistPendingSaveSession();
    }
    return;
  }
  pending.dismissed = true;
  pending.interacted = true;
  pendingSaveByTab.set(tabId, pending);
  await persistPendingSaveSession();
}

/** @deprecated Destination clicks must not dismiss — use markPendingSaveDismissed / clear. */
export async function markPendingSaveInteracted(tabId: number, _currentUrl: string): Promise<void> {
  // No-op: marking "interacted" on any destination pointer/key was clearing the
  // post-redirect save prompt before restore could paint.
  void tabId;
  void _currentUrl;
}

export function wirePendingSaveTabCleanup(): void {
  browser.tabs.onRemoved.addListener((tabId) => {
    if (!pendingSaveByTab.has(tabId)) {
      return;
    }
    pendingSaveByTab.delete(tabId);
    void persistPendingSaveSession();
  });
}
