import { ApiRequestError } from "@okkey/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listDevices = vi.fn();
const registerDevice = vi.fn();
const createDeviceBindChallenge = vi.fn();
const bindDeviceSession = vi.fn();
const requestDeviceKeyRebind = vi.fn();
const fingerprintState = vi.hoisted(() => ({ value: "a".repeat(64) }));
const fingerprint = fingerprintState.value;
const readVaultBundle = vi.fn(() => null as unknown);

const hasDeviceSigningKey = vi.fn(async () => true);
const ensureDeviceSigningPublicKey = vi.fn(async () => btoa("pub-key-32-bytes-pad!!!!!!"));
const signDeviceBindChallenge = vi.fn(async (message: Uint8Array) => message);
const rotateDeviceSigningKey = vi.fn(async () => btoa("new-pub-key-32-bytes-pad!!!!"));
const clearDeviceSigningKey = vi.fn(async () => undefined);
const loadSplitKeyShareWrapKey = vi.fn(
  async (
    _userId: string,
  ): Promise<{
    ed25519Seed: Uint8Array;
    ed25519PublicKey: Uint8Array;
    mlkemDecapsulationKey: Uint8Array;
    mlkemEncapsulationKey: Uint8Array;
  } | null> => ({
    ed25519Seed: new Uint8Array(32).fill(2),
    ed25519PublicKey: new Uint8Array(32).fill(3),
    mlkemDecapsulationKey: new Uint8Array(64).fill(4),
    mlkemEncapsulationKey: new Uint8Array(1184).fill(5),
  }),
);

vi.mock("./deviceFingerprint", async () => {
  const actual = await vi.importActual<typeof import("./deviceFingerprint")>("./deviceFingerprint");
  return {
    ...actual,
    getOrCreateDeviceFingerprint: () => fingerprintState.value,
  };
});

vi.mock("./localVaultBundle", () => ({
  readVaultBundle: (userId: string) => readVaultBundle(userId),
}));

vi.mock("./deviceSigningKey", () => ({
  hasDeviceSigningKey: () => hasDeviceSigningKey(),
  ensureDeviceSigningPublicKey: () => ensureDeviceSigningPublicKey(),
  signDeviceBindChallenge: (message: Uint8Array) => signDeviceBindChallenge(message),
  rotateDeviceSigningKey: () => rotateDeviceSigningKey(),
  clearDeviceSigningKey: () => clearDeviceSigningKey(),
}));

vi.mock("./deviceShareDelivery", () => ({
  prepareOneTimeShareDelivery: vi.fn(async () => null),
  acceptShareDeliveryIfPresent: vi.fn(async () => false),
  discardOneTimeShareDelivery: vi.fn(),
  hasOneTimeShareDelivery: vi.fn(() => true),
  markShareDeliveryReapproval: vi.fn(),
  clearShareDeliveryReapproval: vi.fn(),
  needsShareDeliveryReapproval: vi.fn(() => false),
}));

vi.mock("./deviceShareWire", () => ({
  deviceShareB64ForRegister: vi.fn(async () => ({
    shareB64: btoa("device-share-bytes-32!!!!!!!!!!!!".slice(0, 32)),
    upgradedShareB64: null,
  })),
}));

vi.mock("@okkey/crypto", () => ({
  initCrypto: vi.fn(async () => undefined),
  classifySplitKeyShareBWire: () => "hybrid",
  openStoredSplitKeyShareB: vi.fn(async () => new Uint8Array(32).fill(1)),
  deviceBindWrapSign: () => new Uint8Array([9, 9, 9, 9]),
  wipeBytes: vi.fn(),
}));

vi.mock("@okkey/vault", () => ({
  loadSplitKeyShareWrapKey: (userId: string) => loadSplitKeyShareWrapKey(userId),
}));

import { clearBoundDeviceSession, pollDeviceTrust, resolveDeviceTrust } from "./deviceTrust";

function coreClient(extra?: Record<string, unknown>) {
  return {
    listDevices,
    registerDevice,
    createDeviceBindChallenge,
    bindDeviceSession,
    requestDeviceKeyRebind,
    ...extra,
  } as never;
}

function vaultBundle() {
  return {
    server_key_share_b64: "c2VydmVy",
    device_share_b64: btoa("device-share-bytes-32!!!!!!!!!!!!".slice(0, 32)),
    password_kdf_salt_b64: "c2FsdA==",
    password_kdf_params_version: 1,
    encrypted_private_key: { ciphertext: "x", nonce: "n" },
  };
}

describe("resolveDeviceTrust", () => {
  beforeEach(() => {
    fingerprintState.value = fingerprint;
    vi.clearAllMocks();
    listDevices.mockReset();
    registerDevice.mockReset();
    clearBoundDeviceSession();
    readVaultBundle.mockReturnValue(null);
    hasDeviceSigningKey.mockResolvedValue(true);
    ensureDeviceSigningPublicKey.mockResolvedValue(btoa("pub-key-32-bytes-pad!!!!!!"));
    createDeviceBindChallenge.mockResolvedValue({
      challenge_id: "ch-1",
      challenge: btoa("bind-message"),
      expires_at: "2026-01-01T00:02:00.000Z",
    });
    bindDeviceSession.mockResolvedValue({ device_id: "d-me", status: "trusted" });
  });

  it("registers pending when fingerprint is unknown even without local bundle gate", async () => {
    listDevices
      .mockResolvedValueOnce({
        devices: [
          {
            device_id: "d-old",
            device_fingerprint: "b".repeat(64),
            status: "trusted",
          },
        ],
        pending: [],
      })
      .mockResolvedValueOnce({
        devices: [
          {
            device_id: "d-old",
            device_fingerprint: "b".repeat(64),
            status: "trusted",
          },
        ],
        pending: [
          {
            device_id: "d-new",
            device_fingerprint: fingerprint,
            status: "pending_approval",
          },
        ],
      });
    registerDevice.mockResolvedValue({ device_id: "d-new", status: "pending_approval" });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).toHaveBeenCalledOnce();
    expect(registerDevice.mock.calls[0]?.[0]?.metadata?.reclaim_sole_trusted).toBe(false);
    expect(registerDevice.mock.calls[0]?.[0]?.locale).toBe("en");
    expect(snapshot.status).toBe("pending");
    expect(snapshot.deviceId).toBe("d-new");
    expect(snapshot.approverDevices).toHaveLength(1);
  });

  it("excludes extension devices from pending approvers and tolerates an empty list", async () => {
    const trustedRows = (rows: Array<Record<string, string>>) => ({
      devices: rows.map((row) => ({ device_fingerprint: "", status: "trusted", ...row })),
      pending: [
        { device_id: "d-new", device_fingerprint: fingerprint, status: "pending_approval" },
      ],
    });
    registerDevice.mockResolvedValue({ device_id: "d-new", status: "pending_approval" });

    listDevices.mockResolvedValue(
      trustedRows([
        { device_id: "d-web", app_version: "web", client_type: "chrome" },
        { device_id: "d-ext", app_version: "extension", client_type: "chrome" },
        { device_id: "d-ext2", app_version: "1.0", client_type: "extension" },
      ]),
    );
    const mixed = await resolveDeviceTrust(coreClient(), "u1");
    expect(mixed.status).toBe("pending");
    expect(mixed.approverDevices.map((device) => device.device_id)).toEqual(["d-web"]);

    listDevices.mockResolvedValue(
      trustedRows([{ device_id: "d-ext", app_version: "extension", client_type: "firefox" }]),
    );
    const onlyExtensions = await resolveDeviceTrust(coreClient(), "u1");
    expect(onlyExtensions.status).toBe("pending");
    expect(onlyExtensions.approverDevices).toEqual([]);
  });

  it("registers a second profile whose install id only extends the trusted fingerprint", async () => {
    const coarse = "web_app-chrome-linux-unknown";
    fingerprintState.value = `${coarse}.0123456789abcdef`;
    hasDeviceSigningKey.mockResolvedValue(false);
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-trusted",
          device_fingerprint: coarse,
          status: "trusted",
        },
      ],
      pending: [],
    });
    registerDevice.mockResolvedValue({
      device_id: "d-profile-2",
      status: "pending_approval",
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).toHaveBeenCalledOnce();
    expect(registerDevice.mock.calls[0]?.[0]?.device_fingerprint).toBe(fingerprintState.value);
    expect(snapshot.status).toBe("pending");
    expect(snapshot.deviceId).toBe("d-profile-2");
    expect(snapshot.needsRecovery).not.toBe(true);
    fingerprintState.value = fingerprint;
  });

  it("binds a trusted fingerprint with a device-key signature and does not register", async () => {
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-me",
          device_fingerprint: fingerprint,
          status: "trusted",
        },
      ],
      pending: [],
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).not.toHaveBeenCalled();
    expect(createDeviceBindChallenge).toHaveBeenCalledWith("d-me");
    expect(bindDeviceSession).toHaveBeenCalledWith(
      "d-me",
      expect.objectContaining({ challenge_id: "ch-1", signature: expect.any(String) }),
    );
    expect(snapshot.status).toBe("trusted");
    expect(snapshot.deviceId).toBe("d-me");
  });

  it("registers and binds when the unbound device list is empty for a known install", async () => {
    listDevices
      .mockResolvedValueOnce({ devices: [], pending: [], blocked: [] })
      .mockResolvedValueOnce({
        devices: [
          {
            device_id: "d-me",
            device_fingerprint: fingerprint,
            status: "trusted",
          },
        ],
        pending: [],
        blocked: [],
      });
    registerDevice.mockResolvedValue({ device_id: "d-me", status: "trusted" });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).toHaveBeenCalledOnce();
    expect(createDeviceBindChallenge).toHaveBeenCalledWith("d-me");
    expect(bindDeviceSession).toHaveBeenCalled();
    expect(snapshot.status).toBe("trusted");
    expect(snapshot.deviceId).toBe("d-me");
  });

  it("reports blocked from register when the unbound device list is empty", async () => {
    listDevices.mockResolvedValue({ devices: [], pending: [], blocked: [] });
    registerDevice.mockResolvedValue({
      device_id: "d-blocked",
      status: "blocked",
      blocked_until: null,
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).toHaveBeenCalledOnce();
    expect(createDeviceBindChallenge).not.toHaveBeenCalled();
    expect(clearDeviceSigningKey).toHaveBeenCalled();
    expect(snapshot.status).toBe("blocked");
    expect(snapshot.deviceId).toBe("d-blocked");
    expect(snapshot.blockedUntil).toBeNull();
  });

  it("does not demote a trusted device when the browser has no seed and no vault share", async () => {
    hasDeviceSigningKey.mockResolvedValue(false);
    listDevices
      .mockResolvedValueOnce({
        devices: [
          {
            device_id: "d-me",
            device_fingerprint: fingerprint,
            status: "trusted",
          },
          {
            device_id: "d-other",
            device_fingerprint: "b".repeat(64),
            status: "trusted",
          },
        ],
        pending: [],
      })
      .mockResolvedValueOnce({
        devices: [
          {
            device_id: "d-other",
            device_fingerprint: "b".repeat(64),
            status: "trusted",
          },
        ],
        pending: [
          {
            device_id: "d-me",
            device_fingerprint: fingerprint,
            status: "pending_approval",
          },
        ],
      });
    requestDeviceKeyRebind.mockResolvedValue({
      device_id: "d-me",
      status: "pending_approval",
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(requestDeviceKeyRebind).not.toHaveBeenCalled();
    expect(rotateDeviceSigningKey).not.toHaveBeenCalled();
    expect(registerDevice).not.toHaveBeenCalled();
    expect(snapshot.status).toBe("error");
    expect(snapshot.needsRecovery).toBe(true);
    expect(snapshot.deviceId).toBe("d-me");
  });

  it("binds a sole trusted browser that still has the wrap key and no signing seed", async () => {
    hasDeviceSigningKey.mockResolvedValue(false);
    readVaultBundle.mockReturnValue(vaultBundle());
    rotateDeviceSigningKey.mockResolvedValue(btoa("new-pub-key-32-bytes-pad!!!!"));
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-me",
          device_fingerprint: fingerprint,
          status: "trusted",
        },
      ],
      pending: [],
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).not.toHaveBeenCalled();
    expect(requestDeviceKeyRebind).not.toHaveBeenCalled();
    expect(rotateDeviceSigningKey).toHaveBeenCalledOnce();
    expect(bindDeviceSession).toHaveBeenCalledWith(
      "d-me",
      expect.objectContaining({
        challenge_id: "ch-1",
        share_proof: btoa("\t\t\t\t"),
        new_device_public_key: btoa("new-pub-key-32-bytes-pad!!!!"),
      }),
    );
    expect(bindDeviceSession.mock.calls[0]?.[1]?.signature).toBeUndefined();
    expect(snapshot.status).toBe("trusted");
    expect(snapshot.deviceId).toBe("d-me");
    expect(snapshot.needsRecovery).toBeUndefined();
  });

  it("requires recovery when local bundle has a share but no wrap key is stored", async () => {
    hasDeviceSigningKey.mockResolvedValue(false);
    readVaultBundle.mockReturnValue(vaultBundle());
    loadSplitKeyShareWrapKey.mockResolvedValueOnce(null);
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-me",
          device_fingerprint: fingerprint,
          status: "trusted",
        },
      ],
      pending: [],
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(rotateDeviceSigningKey).not.toHaveBeenCalled();
    expect(bindDeviceSession).not.toHaveBeenCalled();
    expect(snapshot.status).toBe("error");
    expect(snapshot.needsRecovery).toBe(true);
    expect(snapshot.errorMessage).toBe("DEVICE_REBIND_REQUIRES_RECOVERY");
  });

  it("requires recovery when sole trusted device has no local seed", async () => {
    hasDeviceSigningKey.mockResolvedValue(false);
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-me",
          device_fingerprint: fingerprint,
          status: "trusted",
        },
      ],
      pending: [],
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(requestDeviceKeyRebind).not.toHaveBeenCalled();
    expect(registerDevice).not.toHaveBeenCalled();
    expect(snapshot.status).toBe("error");
    expect(snapshot.needsRecovery).toBe(true);
    expect(snapshot.errorMessage).toBe("DEVICE_REBIND_REQUIRES_RECOVERY");
  });

  it("rethrows 401 from listDevices so the session can clear to sign-in", async () => {
    listDevices.mockRejectedValue(
      new ApiRequestError(401, { error: "AUTH_REQUIRED", message: "auth required" }),
    );

    await expect(resolveDeviceTrust(coreClient(), "u1")).rejects.toMatchObject({
      name: "ApiRequestError",
      status: 401,
    });
    expect(registerDevice).not.toHaveBeenCalled();
  });

  it("treats active blocked fingerprint as blocked even when a trusted row also matches", async () => {
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-trusted",
          device_fingerprint: fingerprint,
          status: "trusted",
        },
      ],
      pending: [],
      blocked: [
        {
          device_id: "d-blocked",
          device_fingerprint: fingerprint,
          status: "blocked",
          blocked_until: null,
        },
      ],
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).not.toHaveBeenCalled();
    expect(clearDeviceSigningKey).toHaveBeenCalled();
    expect(snapshot.status).toBe("blocked");
    expect(snapshot.deviceId).toBe("d-blocked");
    expect(snapshot.blockedUntil).toBeNull();
  });

  it("reclaims sole trusted device only for legacy hex fingerprints with a local vault bundle", async () => {
    const legacyFp = "c".repeat(64);
    readVaultBundle.mockReturnValue(vaultBundle());
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-old",
          device_fingerprint: legacyFp,
          status: "trusted",
          client_type: "web",
        },
      ],
      pending: [],
    });
    registerDevice.mockResolvedValue({ device_id: "d-old", status: "trusted" });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).toHaveBeenCalledOnce();
    expect(registerDevice.mock.calls[0]?.[0]?.metadata?.reclaim_sole_trusted).toBe(true);
    expect(registerDevice.mock.calls[0]?.[0]?.metadata?.previous_device_id).toBe("d-old");
    expect(registerDevice.mock.calls[0]?.[0]?.metadata?.previous_device_fingerprint).toBe(
      legacyFp,
    );
    expect(snapshot.status).toBe("trusted");
    expect(snapshot.deviceId).toBe("d-old");
  });

  it("does not reclaim when sole trusted fingerprint is already structured", async () => {
    readVaultBundle.mockReturnValue(vaultBundle());
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-firefox",
          device_fingerprint: "web_app-firefox-macos-abc123",
          status: "trusted",
          client_type: "web",
        },
      ],
      pending: [],
    });
    registerDevice.mockResolvedValue({ device_id: "d-new", status: "pending_approval" });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).toHaveBeenCalledOnce();
    expect(registerDevice.mock.calls[0]?.[0]?.metadata?.reclaim_sole_trusted).toBe(false);
    expect(snapshot.status).toBe("pending");
  });

  it("bootstraps trusted when vault bundle exists and no trusted devices remain", async () => {
    readVaultBundle.mockReturnValue(vaultBundle());
    listDevices
      .mockResolvedValueOnce({
        devices: [],
        pending: [
          {
            device_id: "d-pending",
            device_fingerprint: fingerprint,
            status: "pending_approval",
          },
        ],
      })
      .mockResolvedValueOnce({
        devices: [
          {
            device_id: "d-pending",
            device_fingerprint: fingerprint,
            status: "trusted",
          },
        ],
        pending: [],
      });
    registerDevice.mockResolvedValue({ device_id: "d-pending", status: "trusted" });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).toHaveBeenCalledOnce();
    expect(registerDevice.mock.calls[0]?.[0]?.metadata?.reclaim_sole_trusted).toBe(false);
    expect(snapshot.status).toBe("trusted");
    expect(snapshot.deviceId).toBe("d-pending");
  });

  it("keeps a pending_approval row pending when it is returned with trusted devices", async () => {
    hasDeviceSigningKey.mockResolvedValue(false);
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-new",
          device_fingerprint: fingerprint,
          status: "pending_approval",
        },
      ],
      pending: [],
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).not.toHaveBeenCalled();
    expect(snapshot.status).toBe("pending");
    expect(snapshot.deviceId).toBe("d-new");
    expect(snapshot.needsRecovery).toBeUndefined();
  });

  it("does not require recovery for a pending device whose approvers are hidden", async () => {
    hasDeviceSigningKey.mockResolvedValue(false);
    listDevices.mockResolvedValue({
      devices: [],
      pending: [
        {
          device_id: "d-new",
          device_fingerprint: fingerprint,
          status: "pending_approval",
        },
      ],
    });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(registerDevice).not.toHaveBeenCalled();
    expect(snapshot.status).toBe("pending");
    expect(snapshot.needsRecovery).toBeUndefined();
  });

  it("binds via wrap proof when register returns DEVICE_FINGERPRINT_ALREADY_TRUSTED", async () => {
    // Sign-out wiped the signing key; unbound GET /devices is empty; register
    // mints a new key that conflicts with the trusted row.
    hasDeviceSigningKey.mockResolvedValue(true);
    readVaultBundle.mockReturnValue(vaultBundle());
    listDevices
      .mockResolvedValueOnce({ devices: [], pending: [], blocked: [] })
      .mockResolvedValueOnce({
        devices: [
          {
            device_id: "d-trusted",
            device_fingerprint: fingerprint,
            status: "trusted",
          },
        ],
        pending: [],
      });
    registerDevice.mockRejectedValue(
      new ApiRequestError(409, {
        error: "DEVICE_FINGERPRINT_ALREADY_TRUSTED",
        message: "trusted device keys cannot be replaced",
        requestId: "req-1",
        details: { device_id: "d-trusted" },
      }),
    );
    rotateDeviceSigningKey.mockResolvedValue(btoa("new-pub-key-32-bytes-pad!!!!"));
    bindDeviceSession.mockResolvedValue({ device_id: "d-trusted", status: "trusted" });

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(clearDeviceSigningKey).toHaveBeenCalled();
    expect(createDeviceBindChallenge).toHaveBeenCalledWith("d-trusted");
    expect(bindDeviceSession).toHaveBeenCalledWith(
      "d-trusted",
      expect.objectContaining({
        challenge_id: "ch-1",
        share_proof: expect.any(String),
        new_device_public_key: btoa("new-pub-key-32-bytes-pad!!!!"),
      }),
    );
    expect(bindDeviceSession.mock.calls[0]?.[1]?.signature).toBeUndefined();
    expect(snapshot.status).toBe("trusted");
    expect(snapshot.deviceId).toBe("d-trusted");
    expect(snapshot.needsRecovery).toBeUndefined();
  });

  it("does not treat register network failures as denied", async () => {
    listDevices.mockResolvedValue({ devices: [], pending: [], blocked: [] });
    registerDevice.mockRejectedValue(new TypeError("Failed to fetch"));

    const snapshot = await resolveDeviceTrust(coreClient(), "u1");

    expect(snapshot.status).toBe("error");
    expect(snapshot.deviceId).toBeNull();
    expect(snapshot.errorMessage).toMatch(/Failed to fetch/i);
  });
});

describe("pollDeviceTrust", () => {
  beforeEach(() => {
    fingerprintState.value = fingerprint;
    vi.clearAllMocks();
    clearBoundDeviceSession();
    hasDeviceSigningKey.mockResolvedValue(true);
    createDeviceBindChallenge.mockResolvedValue({
      challenge_id: "ch-1",
      challenge: btoa("bind-message"),
      expires_at: "2026-01-01T00:02:00.000Z",
    });
    bindDeviceSession.mockResolvedValue({ device_id: "d-me", status: "trusted" });
  });

  it("binds an unbound trusted fingerprint instead of reporting trusted", async () => {
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-me",
          device_fingerprint: fingerprint,
          status: "trusted",
        },
      ],
      pending: [],
    });

    const snapshot = await pollDeviceTrust(coreClient(), fingerprint, null);

    expect(createDeviceBindChallenge).toHaveBeenCalledWith("d-me");
    expect(bindDeviceSession).toHaveBeenCalled();
    expect(snapshot.status).toBe("trusted");
    expect(snapshot.deviceId).toBe("d-me");
  });

  it("treats pending_approval in the trusted list as still waiting", async () => {
    hasDeviceSigningKey.mockResolvedValue(false);
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-new",
          device_fingerprint: fingerprint,
          status: "pending_approval",
        },
      ],
      pending: [],
    });

    const snapshot = await pollDeviceTrust(coreClient(), fingerprint, "d-new");

    expect(createDeviceBindChallenge).not.toHaveBeenCalled();
    expect(snapshot.status).toBe("pending");
    expect(snapshot.deviceId).toBe("d-new");
    expect(snapshot.needsRecovery).toBeUndefined();
  });

  it("stays pending while the approval row is still listed", async () => {
    listDevices
      .mockResolvedValueOnce({
        devices: [],
        pending: [
          {
            device_id: "d-new",
            device_fingerprint: fingerprint,
            status: "pending_approval",
          },
        ],
      })
      .mockResolvedValueOnce({
        devices: [
          {
            device_id: "d-trusted",
            device_fingerprint: "other-fp",
            status: "trusted",
            device_name: "Phone",
          },
        ],
        pending: [
          {
            device_id: "d-new",
            device_fingerprint: fingerprint,
            status: "pending_approval",
          },
        ],
      });
    bindDeviceSession.mockResolvedValue({ device_id: "d-new", status: "pending" });

    const snapshot = await pollDeviceTrust(coreClient(), fingerprint, "d-new");

    expect(createDeviceBindChallenge).toHaveBeenCalledWith("d-new");
    expect(bindDeviceSession).toHaveBeenCalled();
    expect(snapshot.status).toBe("pending");
    expect(snapshot.deviceId).toBe("d-new");
    expect(snapshot.approverDevices).toEqual([
      expect.objectContaining({ device_id: "d-trusted", device_name: "Phone" }),
    ]);
  });

  it("matches a pending device id even when the decimal forms differ", async () => {
    listDevices.mockResolvedValue({
      devices: [],
      pending: [
        {
          device_id: "000202",
          device_fingerprint: "not-this-browser",
          status: "pending_approval",
        },
      ],
    });

    const snapshot = await pollDeviceTrust(coreClient(), fingerprint, "202");

    expect(snapshot.status).toBe("pending");
    expect(snapshot.deviceId).toBe("000202");
  });

  it("reports rejected only after the pending row is gone without clearing the signing key", async () => {
    listDevices.mockResolvedValue({
      devices: [],
      pending: [],
      blocked: [],
    });

    const snapshot = await pollDeviceTrust(coreClient(), fingerprint, "d-new");

    expect(snapshot.status).toBe("rejected");
    expect(snapshot.deviceId).toBe("d-new");
    expect(clearDeviceSigningKey).not.toHaveBeenCalled();
  });

  it("treats an empty unbound list without a pending id as error, not denied", async () => {
    listDevices.mockResolvedValue({
      devices: [],
      pending: [],
      blocked: [],
    });

    const snapshot = await pollDeviceTrust(coreClient(), fingerprint, null);

    expect(snapshot.status).toBe("error");
    expect(snapshot.deviceId).toBeNull();
    expect(snapshot.errorMessage).toBe("DEVICE_TRUST_STATUS_UNKNOWN");
  });

  it("keeps error when bind proof fails so recovery gate cannot open unbound", async () => {
    listDevices.mockResolvedValue({
      devices: [
        {
          device_id: "d-me",
          device_fingerprint: fingerprint,
          status: "trusted",
        },
      ],
      pending: [],
    });
    bindDeviceSession.mockRejectedValue(new Error("DEVICE_BIND_PROOF_INVALID"));

    const snapshot = await pollDeviceTrust(coreClient(), fingerprint, null);

    expect(snapshot.status).toBe("error");
    expect(snapshot.deviceId).toBe("d-me");
  });
});
