/**
 * Extension registration must always send a hybrid share envelope and must map
 * the "fingerprint already trusted" conflict to recovery / automatic rebind.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ApiRequestError } from "@okkey/api";

import {
  registerExtensionDevice,
  resolveExtensionDeviceTrust,
  retryExtensionDeviceRegistration,
} from "./deviceTrust.ts";
import { deviceTrustErrorMessage } from "./deviceTrustErrorMessage.ts";
import { STORAGE_KEYS } from "./storage.ts";

type StorageAreaMock = {
  get: (keys?: unknown) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
};

function installStorage(store: Record<string, unknown>): () => void {
  const g = globalThis as {
    browser?: {
      storage?: { local?: StorageAreaMock; session?: StorageAreaMock };
      runtime?: { sendMessage?: () => Promise<void> };
    };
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
  g.browser = { storage: { local: area, session: area }, runtime: { async sendMessage() {} } };
  return () => {
    g.browser = previous;
  };
}

function decodeLength(b64: string): number {
  return atob(b64).length;
}

// Not a real envelope: only has to differ from the 32-byte random placeholder.
const FAKE_HYBRID_B64 = btoa("H".repeat(2048));

function registerWithFakes(
  captured: { userId?: string; existingShareB64?: string | null },
): typeof registerExtensionDevice {
  return (core, opts) =>
    registerExtensionDevice(core, {
      ...opts,
      initCrypto: async () => undefined,
      signingPublicKey: async () => "cHVi",
      prepareShareDelivery: async () => null,
      buildDeviceShare: async (input) => {
        captured.userId = input.userId;
        captured.existingShareB64 = input.existingShareB64;
        return { shareB64: FAKE_HYBRID_B64 };
      },
    });
}

function conflictError(deviceId: string): ApiRequestError {
  return new ApiRequestError(409, {
    error: "DEVICE_FINGERPRINT_ALREADY_TRUSTED",
    message: "already trusted",
    details: { device_id: deviceId },
  } as never);
}

const emptyList = { devices: [], pending: [], blocked: [] };

test("retry registration sends a hybrid envelope built for the given user", async () => {
  const restore = installStorage({ [STORAGE_KEYS.deviceFingerprint]: "fp-retry" });
  try {
    const captured: { userId?: string; existingShareB64?: string | null } = {};
    let sent: { device_share?: string } | undefined;
    const snapshot = await retryExtensionDeviceRegistration(
      {
        async listDevices() {
          return emptyList;
        },
        async registerDevice(input: { device_share: string }) {
          sent = input;
          return { device_id: "dev-new", status: "pending_approval" as const };
        },
      } as never,
      "c2hhcmU=",
      "user-1",
      {
        register: registerWithFakes(captured),
        bindWithWrapProof: async () => undefined,
      },
    );
    assert.equal(captured.userId, "user-1");
    assert.equal(captured.existingShareB64, "c2hhcmU=");
    assert.ok(sent?.device_share);
    assert.notEqual(decodeLength(sent.device_share), 32);
    assert.equal(sent.device_share, FAKE_HYBRID_B64);
    assert.equal(snapshot.status, "pending");
  } finally {
    restore();
  }
});

test("registration takes the user id from the stored session when omitted", async () => {
  const restore = installStorage({
    [STORAGE_KEYS.deviceFingerprint]: "fp-session",
    [STORAGE_KEYS.session]: {
      access_token: "token",
      refresh_token: "refresh",
      user_id: "user-from-session",
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    },
  });
  try {
    const captured: { userId?: string } = {};
    let sent: { device_share?: string } | undefined;
    await registerWithFakes(captured)({
      async registerDevice(input: { device_share: string }) {
        sent = input;
        return { device_id: "dev-1", status: "pending_approval" as const };
      },
    } as never);
    assert.equal(captured.userId, "user-from-session");
    assert.equal(sent?.device_share, FAKE_HYBRID_B64);
  } finally {
    restore();
  }
});

test("registration fails locally instead of sending a placeholder share", async () => {
  const restore = installStorage({ [STORAGE_KEYS.deviceFingerprint]: "fp-nouser" });
  try {
    let called = false;
    await assert.rejects(
      registerExtensionDevice(
        {
          async registerDevice() {
            called = true;
            return { device_id: "dev-1", status: "pending_approval" as const };
          },
        } as never,
        {
          initCrypto: async () => undefined,
          signingPublicKey: async () => "cHVi",
          prepareShareDelivery: async () => null,
        },
      ),
      /DEVICE_SHARE_UNAVAILABLE/,
    );
    assert.equal(called, false);
  } finally {
    restore();
  }
});

test("already-trusted conflict without a local share needs recovery and a localized message", async () => {
  const restore = installStorage({ [STORAGE_KEYS.deviceFingerprint]: "fp-conflict" });
  try {
    const captured: { userId?: string } = {};
    const snapshot = await resolveExtensionDeviceTrust(
      {
        async listDevices() {
          return emptyList;
        },
        async registerDevice() {
          throw conflictError("dev-existing");
        },
      } as never,
      {
        forceRegister: true,
        userId: "user-1",
        deps: { register: registerWithFakes(captured) },
      },
    );
    assert.equal(snapshot.status, "error");
    assert.equal(snapshot.needsRecovery, true);
    assert.equal(snapshot.deviceId, "dev-existing");
    const message = deviceTrustErrorMessage(snapshot.errorMessage, (key) => `loc:${key}`);
    assert.equal(message, "loc:web.devicePending.recoveryRequiredBody");
    assert.notEqual(message, "DEVICE_FINGERPRINT_ALREADY_TRUSTED");
  } finally {
    restore();
  }
});

test("already-trusted conflict with share and user id rebinds and returns trusted", async () => {
  const restore = installStorage({ [STORAGE_KEYS.deviceFingerprint]: "fp-rebind" });
  try {
    const captured: { userId?: string } = {};
    let bound: { deviceId: string; userId: string; shareB64: string } | undefined;
    const snapshot = await resolveExtensionDeviceTrust(
      {
        async listDevices() {
          return emptyList;
        },
        async registerDevice() {
          throw conflictError("dev-existing");
        },
      } as never,
      {
        forceRegister: true,
        userId: "user-1",
        deviceShareB64: "c2hhcmU=",
        deps: {
          register: registerWithFakes(captured),
          bindWithWrapProof: async (_core, deviceId, userId, shareB64) => {
            bound = { deviceId, userId, shareB64 };
          },
        },
      },
    );
    assert.deepEqual(bound, {
      deviceId: "dev-existing",
      userId: "user-1",
      shareB64: "c2hhcmU=",
    });
    assert.equal(snapshot.status, "trusted");
    assert.equal(snapshot.deviceId, "dev-existing");
  } finally {
    restore();
  }
});
