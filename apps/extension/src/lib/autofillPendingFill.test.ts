import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

type SessionBag = Record<string, unknown>;

function installSessionMock(initial: SessionBag = {}): {
  store: SessionBag;
} {
  const store: SessionBag = { ...initial };
  const g = globalThis as {
    browser?: {
      storage: {
        session: {
          get: (key: string) => Promise<SessionBag>;
          set: (items: SessionBag) => Promise<void>;
          remove: (key: string) => Promise<void>;
        };
      };
      tabs: { onRemoved: { addListener: (fn: (tabId: number) => void) => void } };
    };
  };
  g.browser = {
    storage: {
      session: {
        async get(key: string) {
          return { [key]: store[key] };
        },
        async set(items: SessionBag) {
          Object.assign(store, items);
        },
        async remove(key: string) {
          delete store[key];
        },
      },
    },
    tabs: { onRemoved: { addListener() {} } },
  };
  return { store };
}

describe("autofillPendingFill multi-step memory", () => {
  afterEach(() => {
    const g = globalThis as { browser?: unknown };
    delete g.browser;
  });

  async function loadFresh() {
    const stamp = `${Date.now()}-${Math.random()}`;
    return import(`./autofillPendingFill.ts?t=${stamp}`);
  }

  it("remembers item for same origin and returns it on get", async () => {
    installSessionMock();
    const api = await loadFresh();
    await api.setPendingFillOffer(3, {
      itemId: "item-1",
      pageUrl: "https://accounts.example.com/identifier",
    });
    const got = await api.getPendingFillOffer(3, "https://accounts.example.com/password");
    assert.equal(got.status, "ok");
    if (got.status === "ok") {
      assert.equal(got.pending.itemId, "item-1");
      assert.equal(got.pending.origin, "https://accounts.example.com");
    }
  });

  it("never returns pending fill on origin mismatch (and clears it)", async () => {
    installSessionMock();
    const api = await loadFresh();
    await api.setPendingFillOffer(3, {
      itemId: "item-1",
      pageUrl: "https://accounts.example.com/identifier",
    });
    const got = await api.getPendingFillOffer(3, "https://evil.example/login");
    assert.equal(got.status, "none");
    const again = await api.getPendingFillOffer(3, "https://accounts.example.com/password");
    assert.equal(again.status, "none");
  });

  it("expires after TTL", async () => {
    installSessionMock();
    const api = await loadFresh();
    const realNow = Date.now;
    try {
      let now = 1_000_000;
      Date.now = () => now;
      await api.setPendingFillOffer(9, {
        itemId: "item-ttl",
        pageUrl: "https://login.example/step1",
      });
      now += 6 * 60_000;
      const got = await api.getPendingFillOffer(9, "https://login.example/step2");
      assert.equal(got.status, "none");
    } finally {
      Date.now = realNow;
    }
  });

  it("clearAllPendingFillOffers wipes session storage", async () => {
    const { store } = installSessionMock();
    const api = await loadFresh();
    await api.setPendingFillOffer(1, {
      itemId: "x",
      pageUrl: "https://a.example/login",
    });
    assert.ok(store["okkey.autofill.pendingFillByTab"]);
    await api.clearAllPendingFillOffers();
    assert.equal(store["okkey.autofill.pendingFillByTab"], undefined);
  });
});
