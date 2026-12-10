import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./browserEnvironment", async () => {
  const actual = await vi.importActual<typeof import("./browserEnvironment")>("./browserEnvironment");
  return actual;
});

import {
  DeviceFingerprintCryptoUnavailableError,
  getOrCreateDeviceFingerprint,
  randomInstallId,
} from "./deviceFingerprint";
import {
  DEVICE_FINGERPRINT_KEY,
  VAULT_BUNDLE_STORAGE_KEY,
  vaultBundleScopedStorageKey,
} from "./storageKeys";

const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const COARSE = "web_app-chrome-macos-10.15.7";

function memoryStorage(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    snapshot: () => store,
  };
}

describe("getOrCreateDeviceFingerprint", () => {
  afterEach(() => {
    delete window.__OKKEY_RUNTIME__;
    vi.unstubAllGlobals();
  });

  it("gives a new profile a stable install id under the user-agent prefix", () => {
    vi.stubGlobal("navigator", { userAgent: CHROME_MAC });
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);

    const first = getOrCreateDeviceFingerprint();
    const second = getOrCreateDeviceFingerprint();
    expect(first).toBe(second);
    expect(first.startsWith(`${COARSE}.`)).toBe(true);
    expect(first).toMatch(/\.([a-f0-9]{16})$/);
    expect(storage.snapshot().get(DEVICE_FINGERPRINT_KEY)).toBe(first);
  });

  it("keeps two empty profiles from sharing one fingerprint", () => {
    vi.stubGlobal("navigator", { userAgent: CHROME_MAC });
    const firstStorage = memoryStorage();
    vi.stubGlobal("localStorage", firstStorage);
    const first = getOrCreateDeviceFingerprint();

    const secondStorage = memoryStorage();
    vi.stubGlobal("localStorage", secondStorage);
    const second = getOrCreateDeviceFingerprint();

    expect(first).not.toBe(second);
    expect(second.startsWith(`${COARSE}.`)).toBe(true);
  });

  it("keeps the unsuffixed id for a profile that already registered this browser", () => {
    vi.stubGlobal("navigator", { userAgent: CHROME_MAC });
    const storage = memoryStorage({
      [DEVICE_FINGERPRINT_KEY]: COARSE,
      [vaultBundleScopedStorageKey("user-1")]: "{\"device_share_b64\":\"abc\"}",
    });
    vi.stubGlobal("localStorage", storage);

    expect(getOrCreateDeviceFingerprint()).toBe(COARSE);
    expect(storage.snapshot().get(DEVICE_FINGERPRINT_KEY)).toBe(COARSE);
  });

  it("replaces a cached unsuffixed id when this profile has no device material", () => {
    vi.stubGlobal("navigator", { userAgent: CHROME_MAC });
    const storage = memoryStorage({
      [DEVICE_FINGERPRINT_KEY]: COARSE,
    });
    vi.stubGlobal("localStorage", storage);

    const created = getOrCreateDeviceFingerprint();
    expect(created.startsWith(`${COARSE}.`)).toBe(true);
    expect(created).not.toBe(COARSE);
    expect(storage.snapshot().get(VAULT_BUNDLE_STORAGE_KEY)).toBeUndefined();
  });

  it("restores the unsuffixed id when the cache was cleared but the vault remains", () => {
    vi.stubGlobal("navigator", { userAgent: CHROME_MAC });
    const storage = memoryStorage({
      [VAULT_BUNDLE_STORAGE_KEY]: "{\"device_share_b64\":\"abc\"}",
    });
    vi.stubGlobal("localStorage", storage);

    expect(getOrCreateDeviceFingerprint()).toBe(COARSE);
    expect(storage.snapshot().get(DEVICE_FINGERPRINT_KEY)).toBe(COARSE);
  });

  it("uses desktop_app fingerprint prefix when runtime channel is Desktop", () => {
    window.__OKKEY_RUNTIME__ = { channel: "Desktop", apiBaseUrl: "http://localhost:4000" };
    vi.stubGlobal("navigator", { userAgent: CHROME_MAC });
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);

    const fingerprint = getOrCreateDeviceFingerprint();
    expect(fingerprint.startsWith("desktop_app-")).toBe(true);
    expect(fingerprint.includes("web_app-")).toBe(false);
  });
});

describe("randomInstallId", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses randomUUID when available and never calls Math.random", () => {
    const mathSpy = vi.spyOn(Math, "random");
    const id = randomInstallId({
      randomUUID: () => "550e8400-e29b-41d4-a716-446655440000",
    } as Crypto);
    expect(id).toBe("550e8400e29b41d4");
    expect(mathSpy).not.toHaveBeenCalled();
  });

  it("uses getRandomValues when randomUUID is missing", () => {
    const getRandomValues = vi.fn((array: Uint8Array) => {
      for (let index = 0; index < array.length; index += 1) {
        array[index] = index + 1;
      }
      return array;
    });
    const mathSpy = vi.spyOn(Math, "random");
    const id = randomInstallId({ getRandomValues } as unknown as Crypto);
    expect(getRandomValues).toHaveBeenCalled();
    expect(id).toBe("0102030405060708");
    expect(mathSpy).not.toHaveBeenCalled();
  });

  it("throws when getRandomValues is missing and never calls Math.random", () => {
    const mathSpy = vi.spyOn(Math, "random");
    expect(() => randomInstallId(null)).toThrow(DeviceFingerprintCryptoUnavailableError);
    expect(() => randomInstallId({} as Crypto)).toThrow(DeviceFingerprintCryptoUnavailableError);
    expect(mathSpy).not.toHaveBeenCalled();
  });
});
