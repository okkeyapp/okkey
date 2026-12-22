import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiRequestError } from "@okkey/api";

const openDeviceShareDelivery = vi.fn(async () => new Uint8Array(32).fill(3));
const wipeBytes = vi.fn();
const wipeOneTimeDeliveryPrivateKeys = vi.fn();
const envelopeB64ForPlaintextShare = vi.fn(async () => "hybrid-envelope");

vi.mock("@okkey/crypto", () => ({
  generateOneTimeDeliveryKeyPair: vi.fn(),
  initCrypto: vi.fn(async () => undefined),
  openDeviceShareDelivery: (...args: unknown[]) =>
    openDeviceShareDelivery(...(args as Parameters<typeof openDeviceShareDelivery>)),
  openStoredSplitKeyShareB: vi.fn(),
  sealDeviceShareForOneTimeKey: vi.fn(),
  wipeBytes: (...args: unknown[]) => wipeBytes(...(args as Parameters<typeof wipeBytes>)),
  wipeOneTimeDeliveryPrivateKeys: (...args: unknown[]) =>
    wipeOneTimeDeliveryPrivateKeys(...(args as Parameters<typeof wipeOneTimeDeliveryPrivateKeys>)),
}));

vi.mock("@okkey/vault", () => ({
  envelopeB64ForPlaintextShare: (...args: unknown[]) =>
    envelopeB64ForPlaintextShare(...(args as Parameters<typeof envelopeB64ForPlaintextShare>)),
  loadSplitKeyShareWrapKey: vi.fn(),
}));

vi.mock("./localVaultBundle", () => ({
  readVaultBundle: vi.fn(() => ({ device_share_b64: "old" })),
  writeVaultBundle: vi.fn(),
}));

import { acceptShareDeliveryIfPresent, prepareOneTimeShareDelivery } from "./deviceShareDelivery";

const STORAGE_KEY = "okkey.device.share_delivery_keypair";

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

describe("acceptShareDeliveryIfPresent", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    openDeviceShareDelivery.mockClear();
    wipeBytes.mockClear();
    wipeOneTimeDeliveryPrivateKeys.mockClear();
    envelopeB64ForPlaintextShare.mockClear();
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        fingerprint: "fp-1",
        x25519PrivateB64: btoa(String.fromCharCode(1, 2, 3, 4)),
        mlkemPrivateB64: btoa(String.fromCharCode(5, 6)),
      }),
    );
  });

  it("treats a null envelope as not ready yet without claiming", async () => {
    const confirm = vi.fn();
    const accepted = await acceptShareDeliveryIfPresent(
      {
        getDeviceShareDelivery: async () => ({
          share_delivery_envelope: null,
          expires_at: null,
        }),
        confirmDeviceShareDelivery: confirm,
      } as never,
      "fp-1",
      "dev-1",
      "user-1",
    );

    expect(accepted).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(openDeviceShareDelivery).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
  });

  it("still treats legacy 404 polling responses as not ready yet", async () => {
    const accepted = await acceptShareDeliveryIfPresent(
      {
        getDeviceShareDelivery: async () => {
          throw new ApiRequestError(404, {
            error: "DEVICE_SHARE_DELIVERY_NOT_FOUND",
            message: "missing",
            requestId: "req-1",
          });
        },
        confirmDeviceShareDelivery: vi.fn(),
      } as never,
      "fp-1",
      "dev-1",
      "user-1",
    );

    expect(accepted).toBe(false);
    expect(openDeviceShareDelivery).not.toHaveBeenCalled();
  });

  it("claims a present envelope and clears the one-time key", async () => {
    const confirm = vi.fn(async () => ({ device_id: "dev-1", status: "trusted" as const }));
    const accepted = await acceptShareDeliveryIfPresent(
      {
        getDeviceShareDelivery: async () => ({
          share_delivery_envelope: btoa("envelope"),
          expires_at: "2099-01-01T00:00:00.000Z",
        }),
        confirmDeviceShareDelivery: confirm,
      } as never,
      "fp-1",
      "dev-1",
      "user-1",
    );

    expect(accepted).toBe(true);
    expect(confirm).toHaveBeenCalledWith("dev-1", "hybrid-envelope");
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe("prepareOneTimeShareDelivery", () => {
  it("is exported for registration callers", () => {
    expect(typeof prepareOneTimeShareDelivery).toBe("function");
  });
});
