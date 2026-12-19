/**
 * Profile bootstrap must not overwrite the visitor's active UI locale
 * (browser-detected or explicitly chosen) with the account profile locale.
 */
import { render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getAccountProfile = vi.hoisted(() =>
  vi.fn(async () => ({
    email: "demo@example.com",
    first_name: "Demo",
    last_name: "User",
    locale: "en",
    billing_region: null,
    vault_idle_lock_seconds: 900,
    master_password_changed_at: null,
    product_tour_completed: true,
    product_tour_step: 1,
  })),
);

const resolveDeviceTrust = vi.hoisted(() =>
  vi.fn(async () => ({
    status: "trusted" as const,
    deviceId: "device-1",
    approverDevices: [],
  })),
);

vi.mock("@okkey/crypto", () => ({
  buildVaultUnlockAttestation: vi.fn(),
  decryptUserIdentityFromEncryptedBlob: vi.fn(),
  UnsupportedIdentityBundleError: class UnsupportedIdentityBundleError extends Error {},
  reconstructVaultKeyWithMasterPassword: vi.fn(),
  rebalanceServerShareForNewPassword: vi.fn(),
  derivePasswordShareC: vi.fn(),
  wipeBytes: vi.fn(),
  initCrypto: vi.fn(async () => {}),
}));

vi.mock("@okkey/vault", () => ({
  beginServerKeyShareFetch: vi.fn(),
  clearRememberedServerKeyShares: vi.fn(),
  commitFetchedServerKeyShare: vi.fn(),
  ensureMlDsaIdentityOnUnlock: vi.fn(),
  mergeDeviceShareFromServer: vi.fn(),
  rememberServerKeyShare: vi.fn(),
  DEFAULT_VAULT_DEVICE_PREFS: {
    biometricEnabled: false,
    pinEnabled: false,
    idleLockSeconds: 900,
    clipboardClearSeconds: 30,
    lockOnDeviceSleep: false,
    lockOnPopupClose: false,
  },
  CLIPBOARD_CLEAR_OPTIONS_SECONDS: [15, 30, 60],
  IDLE_LOCK_OPTIONS_SECONDS: [300, 900],
  SECTION_REAUTH_ZONE_IDS: [],
  lockOnSleepMigrationMarkerValue: () => "1",
  needsFreshLockOnSleepDefaultMark: () => false,
  resolveVaultDevicePrefsRead: () => ({
    biometricEnabled: false,
    pinEnabled: false,
    idleLockSeconds: 900,
    clipboardClearSeconds: 30,
    lockOnDeviceSleep: false,
    lockOnPopupClose: false,
  }),
  serializeVaultDevicePrefs: (prefs: unknown) => JSON.stringify(prefs),
  vaultDevicePrefsKey: (userId: string) => `prefs:${userId}`,
  vaultLockOnSleepMigrationKey: (userId: string) => `lock-sleep:${userId}`,
}));

vi.mock("./vaultDevicePrefs", () => ({
  readVaultDevicePrefs: () => ({
    biometricEnabled: false,
    pinEnabled: false,
    clipboardClearSeconds: 30,
    lockOnDeviceSleep: false,
    lockOnPopupClose: false,
  }),
  patchVaultDevicePrefs: vi.fn(),
}));

vi.mock("./vaultIdleLockMs", () => ({
  DEFAULT_VAULT_IDLE_LOCK_MS: 900_000,
  vaultIdleLockMsFromServerSeconds: (seconds: number) => Math.trunc(seconds) * 1000,
}));

vi.mock("../api/client", () => ({
  createPublicApiClient: () => ({}),
  createAuthSdk: () => ({}),
  createAuthenticatedCoreClient: () => ({
    getAccountProfile,
    getVaultUnlockBootstrap: vi.fn(async () => {
      throw new Error("not needed");
    }),
  }),
}));

vi.mock("./deviceTrust", async () => {
  const actual = await vi.importActual<typeof import("./deviceTrust")>("./deviceTrust");
  return {
    ...actual,
    resolveDeviceTrust: (...args: unknown[]) => resolveDeviceTrust(...args),
    pollDeviceTrust: vi.fn(),
    registerCurrentBrowserDevice: vi.fn(),
    clearBoundDeviceSession: vi.fn(),
  };
});

import { LocaleProvider, useLocale } from "../locale/LocaleContext";
import { LOCALE_STORAGE_KEY } from "../locale/localeStorage";
import { AuthVaultProvider, useAuthVault } from "./AuthVaultContext";
import { SESSION_STORAGE_KEY } from "./storageKeys";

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
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function LocaleProbe({ onLocale }: { onLocale: (locale: string) => void }) {
  const { locale } = useLocale();
  onLocale(locale);
  return null;
}

function AuthProbe({ onReady }: { onReady: (api: ReturnType<typeof useAuthVault>) => void }) {
  const api = useAuthVault();
  onReady(api);
  return null;
}

describe("AuthVaultProvider locale preservation", () => {
  let latestLocale = "en";
  let latestAuth: ReturnType<typeof useAuthVault> | null = null;

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    latestLocale = "en";
    latestAuth = null;
    getAccountProfile.mockClear();
    resolveDeviceTrust.mockClear();
    localStorage.setItem(LOCALE_STORAGE_KEY, "ru");
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        access_token: "test-token",
        user_id: "user-demo-1",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps an explicit ru UI locale after profile fetch returns locale en", async () => {
    render(
      <MemoryRouter>
        <LocaleProvider>
          <AuthVaultProvider>
            <LocaleProbe
              onLocale={(locale) => {
                latestLocale = locale;
              }}
            />
            <AuthProbe
              onReady={(api) => {
                latestAuth = api;
              }}
            />
          </AuthVaultProvider>
        </LocaleProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(latestAuth).not.toBeNull();
      expect(latestAuth!.deviceTrustStatus).toBe("trusted");
    });
    await waitFor(() => {
      expect(getAccountProfile).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(latestLocale).toBe("ru");
    });
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("ru");
  });

  it("keeps a browser-detected ru locale when nothing is stored and profile is en", async () => {
    localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, "languages", {
      configurable: true,
      get: () => ["ru-RU", "en-US"],
    });
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => "ru-RU",
    });

    render(
      <MemoryRouter>
        <LocaleProvider>
          <AuthVaultProvider>
            <LocaleProbe
              onLocale={(locale) => {
                latestLocale = locale;
              }}
            />
            <AuthProbe
              onReady={(api) => {
                latestAuth = api;
              }}
            />
          </AuthVaultProvider>
        </LocaleProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(latestAuth).not.toBeNull();
      expect(latestAuth!.deviceTrustStatus).toBe("trusted");
    });
    await waitFor(() => {
      expect(getAccountProfile).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(latestLocale).toBe("ru");
    });
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).not.toBe("en");
  });
});
