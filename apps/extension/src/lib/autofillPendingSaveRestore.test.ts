import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  resolveDropStagedAction,
  shouldClearPendingAfterSaveOffer,
  shouldRestorePendingSave,
} from "./autofillPendingSavePolicy.ts";

const SESSION_KEY = "okkey.autofill.pendingSaveByTab";

type Bag = Record<string, unknown>;

function installBrowserMock(initial: Bag = {}): {
  store: Bag;
  removedListeners: Array<(tabId: number) => void>;
} {
  const store: Bag = { ...initial };
  const removedListeners: Array<(tabId: number) => void> = [];
  (globalThis as { browser?: unknown }).browser = {
    storage: {
      session: {
        async get(key: string) {
          return { [key]: store[key] };
        },
        async set(items: Bag) {
          Object.assign(store, JSON.parse(JSON.stringify(items)));
        },
        async remove(key: string) {
          delete store[key];
        },
      },
    },
    tabs: { onRemoved: { addListener: (fn: (tabId: number) => void) => removedListeners.push(fn) } },
  };
  return { store, removedListeners };
}

async function loadFresh() {
  return import(`./autofillPendingSave.ts?t=${Date.now()}-${Math.random()}`);
}

const OFFER = {
  username: "alice",
  password: "new-pass",
  captureUrl: "https://github.com/settings/security",
  websiteUrl: "https://github.com/",
  formType: "unknown",
};

describe("pending save offer persistence", () => {
  afterEach(() => {
    delete (globalThis as { browser?: unknown }).browser;
  });

  it("survives repeated reloads until answered", async () => {
    installBrowserMock();
    const api = await loadFresh();
    await api.setPendingSaveOffer(1, OFFER);
    for (let i = 0; i < 3; i += 1) {
      const got = await api.getPendingSaveOffer(1);
      assert.equal(got.status, "ok");
    }
  });

  it("survives a service worker restart via session storage", async () => {
    const mock = installBrowserMock();
    const first = await loadFresh();
    await first.setPendingSaveOffer(5, OFFER);
    const second = await loadFresh();
    const got = await second.getPendingSaveOffer(5);
    assert.equal(got.status, "ok");
    assert.ok(mock.store[SESSION_KEY]);
  });

  it("restores an offer older than 90s but within the extended TTL", async () => {
    const api0 = await (async () => {
      installBrowserMock();
      return loadFresh();
    })();
    assert.ok(api0.PENDING_SAVE_TTL_MS > 90_000);
    installBrowserMock({
      [SESSION_KEY]: {
        "8": { ...OFFER, createdAt: Date.now() - 5 * 60_000, dismissed: false, interacted: false },
      },
    });
    const api = await loadFresh();
    const got = await api.getPendingSaveOffer(8);
    assert.equal(got.status, "ok");
  });

  it("drops an expired offer", async () => {
    const api0 = await (async () => {
      installBrowserMock();
      return loadFresh();
    })();
    const expiredAge = api0.PENDING_SAVE_TTL_MS + 1_000;
    installBrowserMock({
      [SESSION_KEY]: {
        "9": { ...OFFER, createdAt: Date.now() - expiredAge, dismissed: false, interacted: false },
      },
    });
    const api = await loadFresh();
    const got = await api.getPendingSaveOffer(9);
    assert.equal(got.status, "none");
  });

  it("does not restore a dismissed offer", async () => {
    installBrowserMock();
    const api = await loadFresh();
    await api.setPendingSaveOffer(2, OFFER);
    await api.markPendingSaveDismissed(2);
    assert.equal((await api.getPendingSaveOffer(2)).status, "none");
    const reloaded = await loadFresh();
    assert.equal((await reloaded.getPendingSaveOffer(2)).status, "none");
  });

  it("is cleared after explicit save", async () => {
    installBrowserMock();
    const api = await loadFresh();
    await api.setPendingSaveOffer(3, OFFER);
    await api.clearPendingSaveOffer(3);
    assert.equal((await api.getPendingSaveOffer(3)).status, "none");
    const reloaded = await loadFresh();
    assert.equal((await reloaded.getPendingSaveOffer(3)).status, "none");
  });

  it("is removed when the tab closes", async () => {
    const mock = installBrowserMock();
    const api = await loadFresh();
    api.wirePendingSaveTabCleanup();
    await api.setPendingSaveOffer(4, OFFER);
    for (const listener of mock.removedListeners) {
      listener(4);
    }
    assert.equal((await api.getPendingSaveOffer(4)).status, "none");
  });

  it("clearAllPendingSaveOffers wipes every tab", async () => {
    installBrowserMock();
    const api = await loadFresh();
    await api.setPendingSaveOffer(1, OFFER);
    await api.setPendingSaveOffer(2, OFFER);
    await api.clearAllPendingSaveOffers();
    assert.equal((await api.getPendingSaveOffer(1)).status, "none");
    assert.equal((await api.getPendingSaveOffer(2)).status, "none");
  });

  it("re-staging identical credentials keeps the original creation time", async () => {
    installBrowserMock();
    const api = await loadFresh();
    await api.setPendingSaveOffer(6, OFFER);
    const a = await api.getPendingSaveOffer(6);
    await api.setPendingSaveOffer(6, OFFER);
    const b = await api.getPendingSaveOffer(6);
    assert.equal(a.status === "ok" && b.status === "ok" && a.pending.createdAt === b.pending.createdAt, true);
  });
});

describe("pending save decision helpers", () => {
  const live = { dismissed: false, interacted: false };

  it("restores an unanswered offer on a normal top-frame page", () => {
    assert.equal(
      shouldRestorePendingSave({ isTopFrame: true, isOauthIdpHost: false, offerVisible: false, pending: live }),
      true,
    );
  });

  it("does not restore dismissed, in IdP hosts, in subframes or when already visible", () => {
    const base = { isTopFrame: true, isOauthIdpHost: false, offerVisible: false, pending: live };
    assert.equal(shouldRestorePendingSave({ ...base, pending: { dismissed: true, interacted: true } }), false);
    assert.equal(shouldRestorePendingSave({ ...base, isOauthIdpHost: true }), false);
    assert.equal(shouldRestorePendingSave({ ...base, isTopFrame: false }), false);
    assert.equal(shouldRestorePendingSave({ ...base, offerVisible: true }), false);
  });

  it("clears only on an authoritative none answer", () => {
    assert.equal(shouldClearPendingAfterSaveOffer("none"), true);
    assert.equal(shouldClearPendingAfterSaveOffer("signed-out"), false);
    assert.equal(shouldClearPendingAfterSaveOffer("locked"), false);
    assert.equal(shouldClearPendingAfterSaveOffer("save"), false);
    assert.equal(shouldClearPendingAfterSaveOffer("update"), false);
  });

  it("rolling back a staged form keeps an earlier unanswered offer", () => {
    assert.deepEqual(resolveDropStagedAction({ id: 1 }), { kind: "restore", offer: { id: 1 } });
    assert.deepEqual(resolveDropStagedAction(null), { kind: "clear" });
  });
});
