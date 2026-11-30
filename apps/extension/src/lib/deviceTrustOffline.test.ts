/**
 * TSK-421: offline unlock must not open on revoked/forbidden API answers.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveExtensionDeviceTrust } from "./deviceTrust.ts";
import { STORAGE_KEYS } from "./storage.ts";

type StorageAreaMock = {
  get: (keys?: unknown) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
};

function installLocalStorage(store: Record<string, unknown>): () => void {
  const g = globalThis as {
    browser?: { storage?: { local?: StorageAreaMock; session?: StorageAreaMock } };
  };
  const previous = g.browser;
  const area: StorageAreaMock = {
    async get(keys) {
      if (typeof keys === "string") {
        return keys in store ? { [keys]: store[keys] } : {};
      }
      return { ...store };
    },
    async set(items) {
      Object.assign(store, items);
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete store[key];
      }
    },
  };
  g.browser = { storage: { local: area, session: area } };
  return () => {
    g.browser = previous;
  };
}

function apiError(status: number): Error {
  const err = new Error(`api ${status}`) as Error & { name: string; status: number };
  err.name = "ApiRequestError";
  err.status = status;
  return err;
}

test("resolveExtensionDeviceTrust marks transport failures as serverUnreachable", async () => {
  const restore = installLocalStorage({
    [STORAGE_KEYS.deviceFingerprint]: "fp-offline-1",
  });
  try {
    const snapshot = await resolveExtensionDeviceTrust({
      async listDevices() {
        throw new TypeError("Failed to fetch");
      },
    } as never);
    assert.equal(snapshot.status, "error");
    assert.equal(snapshot.serverUnreachable, true);
  } finally {
    restore();
  }
});

test("resolveExtensionDeviceTrust marks 5xx as serverUnreachable", async () => {
  const restore = installLocalStorage({
    [STORAGE_KEYS.deviceFingerprint]: "fp-offline-5xx",
  });
  try {
    const snapshot = await resolveExtensionDeviceTrust({
      async listDevices() {
        throw apiError(503);
      },
    } as never);
    assert.equal(snapshot.status, "error");
    assert.equal(snapshot.serverUnreachable, true);
  } finally {
    restore();
  }
});

test("resolveExtensionDeviceTrust rethrows 401 — no offline unlock", async () => {
  const restore = installLocalStorage({
    [STORAGE_KEYS.deviceFingerprint]: "fp-offline-401",
  });
  try {
    await assert.rejects(
      () =>
        resolveExtensionDeviceTrust({
          async listDevices() {
            throw apiError(401);
          },
        } as never),
      (err: unknown) =>
        typeof err === "object" &&
        err !== null &&
        (err as { status?: number }).status === 401,
    );
  } finally {
    restore();
  }
});

test("resolveExtensionDeviceTrust rethrows 403 — no offline unlock", async () => {
  const restore = installLocalStorage({
    [STORAGE_KEYS.deviceFingerprint]: "fp-offline-403",
  });
  try {
    await assert.rejects(
      () =>
        resolveExtensionDeviceTrust({
          async listDevices() {
            throw apiError(403);
          },
        } as never),
      (err: unknown) =>
        typeof err === "object" &&
        err !== null &&
        (err as { status?: number }).status === 403,
    );
  } finally {
    restore();
  }
});

test("resolveExtensionDeviceTrust rethrows 404 — no offline unlock", async () => {
  const restore = installLocalStorage({
    [STORAGE_KEYS.deviceFingerprint]: "fp-offline-404",
  });
  try {
    await assert.rejects(
      () =>
        resolveExtensionDeviceTrust({
          async listDevices() {
            throw apiError(404);
          },
        } as never),
      (err: unknown) =>
        typeof err === "object" &&
        err !== null &&
        (err as { status?: number }).status === 404,
    );
  } finally {
    restore();
  }
});
