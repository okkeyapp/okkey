import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createSaveOfferRefreshGuard,
  shouldSkipSaveOfferQuery,
  subscribeMessageListener,
} from "./autofillSaveOfferRefresh.ts";

type Listener = (message: unknown) => void;

function createFakeOnMessage(): {
  target: { addListener(l: Listener): void; removeListener(l: Listener): void };
  emit(message: unknown): void;
  size(): number;
} {
  const listeners = new Set<Listener>();
  return {
    target: {
      addListener: (l) => void listeners.add(l),
      removeListener: (l) => void listeners.delete(l),
    },
    emit: (m) => [...listeners].forEach((l) => l(m)),
    size: () => listeners.size,
  };
}

/** Mirrors the content-script flow: unlocked message -> guarded save-offer refresh. */
function createPrompt(): {
  mode: { value: string };
  queries: () => number;
  onUnlocked(): Promise<void>;
  close(): void;
  resolveQuery(status: "create" | "update" | "none"): void;
} {
  const guard = createSaveOfferRefreshGuard();
  const mode = { value: "unlock-save" };
  const key = "offer-1";
  let lastKey: string | null = key;
  let queryCount = 0;
  let pending: (() => void) | null = null;
  let result: "create" | "update" | "none" = "create";
  return {
    mode,
    queries: () => queryCount,
    close() {
      guard.cancel();
      mode.value = "hidden";
      lastKey = null;
    },
    resolveQuery(status) {
      result = status;
      pending?.();
    },
    async onUnlocked() {
      if (shouldSkipSaveOfferQuery({ lastSaveOfferKey: lastKey, offerKey: key, overlayMode: mode.value, afterUnlock: true })) {
        return;
      }
      if (!guard.begin(key)) {
        return;
      }
      try {
        queryCount += 1;
        await new Promise<void>((resolve) => {
          pending = resolve;
        });
        if (!guard.isCurrent(key)) {
          return;
        }
        if (result === "none") {
          mode.value = "hidden";
        } else {
          // Both create and update offers render in "save" overlay mode.
          mode.value = "save";
        }
      } finally {
        guard.end(key);
      }
    },
  };
}

describe("shouldSkipSaveOfferQuery", () => {
  it("re-evaluates a locked unlock-save prompt after unlock", () => {
    assert.equal(
      shouldSkipSaveOfferQuery({
        lastSaveOfferKey: "k",
        offerKey: "k",
        overlayMode: "unlock-save",
        afterUnlock: true,
      }),
      false,
    );
  });

  it("keeps anti-flicker for SPA URL churn on every save mode", () => {
    for (const overlayMode of ["save", "save-form", "unlock-save"]) {
      assert.equal(
        shouldSkipSaveOfferQuery({ lastSaveOfferKey: "k", offerKey: "k", overlayMode }),
        true,
        overlayMode,
      );
    }
  });

  it("does not force a refresh of an already unlocked save prompt on unlock", () => {
    assert.equal(
      shouldSkipSaveOfferQuery({
        lastSaveOfferKey: "k",
        offerKey: "k",
        overlayMode: "save",
        afterUnlock: true,
      }),
      true,
    );
  });

  it("queries when the offer key changed or the prompt is hidden", () => {
    assert.equal(
      shouldSkipSaveOfferQuery({ lastSaveOfferKey: "a", offerKey: "b", overlayMode: "save" }),
      false,
    );
    assert.equal(
      shouldSkipSaveOfferQuery({ lastSaveOfferKey: "k", offerKey: "k", overlayMode: "hidden" }),
      false,
    );
  });
});

describe("unlock refresh of the locked save prompt", () => {
  it("switches to the save state after the popup unlock notification", async () => {
    const p = createPrompt();
    const run = p.onUnlocked();
    p.resolveQuery("create");
    await run;
    assert.equal(p.mode.value, "save");
    assert.equal(p.queries(), 1);
  });

  it("switches to the save state after the toolbar unlock notification", async () => {
    // Toolbar unlock sends the same broadcast, possibly twice (session restore + unlock).
    const p = createPrompt();
    const first = p.onUnlocked();
    p.resolveQuery("update");
    await first;
    assert.equal(p.mode.value, "save");
  });

  it("closes the prompt when there is nothing to save after unlock", async () => {
    const p = createPrompt();
    const run = p.onUnlocked();
    p.resolveQuery("none");
    await run;
    assert.equal(p.mode.value, "hidden");
  });

  it("does not run duplicate refreshes for repeated unlocked notifications", async () => {
    const p = createPrompt();
    const first = p.onUnlocked();
    const second = p.onUnlocked();
    const third = p.onUnlocked();
    p.resolveQuery("create");
    await Promise.all([first, second, third]);
    assert.equal(p.queries(), 1);
    // Prompt is already in save mode: a late duplicate is skipped as well.
    await p.onUnlocked();
    assert.equal(p.queries(), 1);
  });

  it("drops an in-flight refresh when the prompt is closed", async () => {
    const p = createPrompt();
    const run = p.onUnlocked();
    p.close();
    p.resolveQuery("create");
    await run;
    assert.equal(p.mode.value, "hidden");
  });
});

describe("subscribeMessageListener", () => {
  it("removes the listener exactly once on dispose", () => {
    const bus = createFakeOnMessage();
    const received: unknown[] = [];
    const dispose = subscribeMessageListener(bus.target, (m) => void received.push(m));
    bus.emit("a");
    assert.equal(bus.size(), 1);
    dispose();
    dispose();
    bus.emit("b");
    assert.equal(bus.size(), 0);
    assert.deepEqual(received, ["a"]);
  });
});

describe("createSaveOfferRefreshGuard", () => {
  it("allows a new refresh after end() and after cancel()", () => {
    const g = createSaveOfferRefreshGuard();
    assert.equal(g.begin("k"), true);
    assert.equal(g.begin("k"), false);
    g.end("k");
    assert.equal(g.begin("k"), true);
    g.cancel();
    assert.equal(g.isCurrent("k"), false);
    assert.equal(g.begin("k"), true);
  });
});
