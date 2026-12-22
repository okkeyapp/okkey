/**
 * Post-login auto-unlock: retain master password in RAM, unlock when the device
 * is immediately trusted and the vault bundle is ready; wipe on every other path.
 */
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthVaultProvider, useAuthVault } from "./AuthVaultContext";
import { LocaleProvider } from "../locale/LocaleContext";
import {
  hasPendingLoginMasterPassword,
  resetPendingLoginMasterPasswordForTests,
} from "./pendingLoginMasterPassword";
import { SESSION_STORAGE_KEY, vaultBundleScopedStorageKey } from "./storageKeys";

type TrustSnapshot = {
  status: "trusted" | "pending" | "blocked" | "rejected" | "error";
  deviceId: string;
  blockedUntil: string | null;
  approverDevices: unknown[];
  needsRecovery: boolean;
  needsShareReapproval: boolean;
};

const resolveDeviceTrust = vi.hoisted(() =>
  vi.fn(async (): Promise<TrustSnapshot> => ({
    status: "trusted",
    deviceId: "device-1",
    blockedUntil: null,
    approverDevices: [],
    needsRecovery: false,
    needsShareReapproval: false,
  })),
);

const resolveUnlockServerShare = vi.hoisted(() =>
  vi.fn(async (): Promise<{ shareB64: string }> => ({
    shareB64: btoa("server-share-aaaaaaaaaaaaaaaaaaaa"),
  })),
);

const openBundleDeviceShare = vi.hoisted(() =>
  vi.fn(async (): Promise<Uint8Array> => new Uint8Array(32).fill(2)),
);

const reconstructVaultKeyWithMasterPassword = vi.hoisted(() =>
  vi.fn(async (): Promise<Uint8Array> => new Uint8Array(32).fill(3)),
);

const derivePasswordShareC = vi.hoisted(() =>
  vi.fn(async (): Promise<Uint8Array> => new Uint8Array(32).fill(4)),
);

const decryptUserIdentityFromEncryptedBlob = vi.hoisted(() =>
  vi.fn(async (): Promise<void> => undefined),
);

vi.mock("./deviceTrust", async () => {
  const actual = await vi.importActual<typeof import("./deviceTrust")>("./deviceTrust");
  return {
    ...actual,
    resolveDeviceTrust: () => resolveDeviceTrust(),
  };
});

vi.mock("./resolveUnlockServerShare", () => ({
  resolveUnlockServerShare: () => resolveUnlockServerShare(),
}));

vi.mock("./openDeviceShare", () => ({
  openBundleDeviceShare: () => openBundleDeviceShare(),
}));

vi.mock("@okkey/crypto", async () => {
  const actual = await vi.importActual<typeof import("@okkey/crypto")>("@okkey/crypto");
  return {
    ...actual,
    reconstructVaultKeyWithMasterPassword: () => reconstructVaultKeyWithMasterPassword(),
    derivePasswordShareC: () => derivePasswordShareC(),
    decryptUserIdentityFromEncryptedBlob: () => decryptUserIdentityFromEncryptedBlob(),
    buildVaultUnlockAttestation: vi.fn(async () => ({})),
  };
});

vi.mock("./loginKeyWire", async () => {
  const actual = await vi.importActual<typeof import("./loginKeyWire")>("./loginKeyWire");
  return {
    ...actual,
    enrollLoginVerifierIfMissing: vi.fn(async () => undefined),
  };
});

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

function Probe({
  onReady,
}: {
  onReady: (api: ReturnType<typeof useAuthVault>) => void;
}) {
  const api = useAuthVault();
  onReady(api);
  return null;
}

const USER_ID = "1156820912149601";

function seedBundle(): void {
  const bundle = {
    server_key_share_b64: "",
    device_share_b64: "ZGV2aWNlLXNoYXJl",
    password_kdf_salt_b64: btoa("salt-bytes-here!!!!!!!!"),
    password_kdf_params_version: 1,
    encrypted_private_key: {
      crypto_version: 2,
      algorithm: "xchacha20-poly1305",
      payload: "cGF5bG9hZA==",
      meta: { entity: "identity" },
    },
  };
  localStorage.setItem(vaultBundleScopedStorageKey(USER_ID), JSON.stringify(bundle));
  sessionStorage.setItem("okkey.vault.bundle", JSON.stringify(bundle));
}

describe("post-login vault auto-unlock", () => {
  let latest: ReturnType<typeof useAuthVault> | null = null;

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    resetPendingLoginMasterPasswordForTests();
    latest = null;
    resolveDeviceTrust.mockReset();
    resolveDeviceTrust.mockResolvedValue({
      status: "trusted",
      deviceId: "device-1",
      blockedUntil: null,
      approverDevices: [],
      needsRecovery: false,
      needsShareReapproval: false,
    });
    resolveUnlockServerShare.mockReset();
    resolveUnlockServerShare.mockResolvedValue({
      shareB64: btoa("server-share-aaaaaaaaaaaaaaaaaaaa"),
    });
    openBundleDeviceShare.mockReset();
    openBundleDeviceShare.mockResolvedValue(new Uint8Array(32).fill(2));
    reconstructVaultKeyWithMasterPassword.mockReset();
    reconstructVaultKeyWithMasterPassword.mockResolvedValue(new Uint8Array(32).fill(3));
    derivePasswordShareC.mockReset();
    derivePasswordShareC.mockResolvedValue(new Uint8Array(32).fill(4));
    decryptUserIdentityFromEncryptedBlob.mockReset();
    decryptUserIdentityFromEncryptedBlob.mockResolvedValue(undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: "NOT_FOUND", message: "not found", requestId: "t" }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
  });

  afterEach(() => {
    resetPendingLoginMasterPasswordForTests();
    vi.unstubAllGlobals();
  });

  function renderProvider() {
    return render(
      <MemoryRouter>
        <LocaleProvider>
          <AuthVaultProvider>
            <Probe
              onReady={(api) => {
                latest = api;
              }}
            />
          </AuthVaultProvider>
        </LocaleProvider>
      </MemoryRouter>,
    );
  }

  it("auto-unlocks after master-password login on a trusted device (demo / normal)", async () => {
    seedBundle();
    renderProvider();
    await waitFor(() => expect(latest).not.toBeNull());

    await act(async () => {
      latest!.retainLoginMasterPasswordForAutoUnlock("demo-master-pass");
      latest!.applyAccessTokenResponse({
        access_token: "token-1",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        user_id: USER_ID,
        token_type: "Bearer",
      });
    });

    await waitFor(() => {
      expect(reconstructVaultKeyWithMasterPassword).toHaveBeenCalled();
      expect(latest!.vaultUnlocked).toBe(true);
      expect(latest!.postLoginVaultUnlockPending).toBe(false);
      expect(hasPendingLoginMasterPassword()).toBe(false);
    });
    expect(localStorage.getItem(SESSION_STORAGE_KEY)).toContain("token-1");
  });

  it("auto-unlocks after master-password + 2FA when retain happened before verify", async () => {
    seedBundle();
    renderProvider();
    await waitFor(() => expect(latest).not.toBeNull());

    await act(async () => {
      // Mimic AuthMasterPasswordPage retaining before navigating to 2FA.
      latest!.retainLoginMasterPasswordForAutoUnlock("mp-with-2fa");
    });
    expect(hasPendingLoginMasterPassword()).toBe(true);

    await act(async () => {
      // Mimic AuthTwoFactorPage completing verification.
      latest!.applyAccessTokenResponse({
        access_token: "token-2fa",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        user_id: USER_ID,
        token_type: "Bearer",
      });
    });

    await waitFor(() => {
      expect(latest!.vaultUnlocked).toBe(true);
      expect(hasPendingLoginMasterPassword()).toBe(false);
      expect(latest!.postLoginVaultUnlockPending).toBe(false);
    });
  });

  it("wipes the password when the device is pending manual approval", async () => {
    resolveDeviceTrust.mockResolvedValue({
      status: "pending",
      deviceId: "device-pending",
      blockedUntil: null,
      approverDevices: [],
      needsRecovery: false,
      needsShareReapproval: false,
    });
    renderProvider();
    await waitFor(() => expect(latest).not.toBeNull());

    await act(async () => {
      latest!.retainLoginMasterPasswordForAutoUnlock("keep-not");
      latest!.applyAccessTokenResponse({
        access_token: "token-pending",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        user_id: USER_ID,
        token_type: "Bearer",
      });
    });

    await waitFor(() => {
      expect(latest!.deviceTrustStatus).toBe("pending");
      expect(hasPendingLoginMasterPassword()).toBe(false);
      expect(latest!.postLoginVaultUnlockPending).toBe(false);
    });
    expect(reconstructVaultKeyWithMasterPassword).not.toHaveBeenCalled();
    expect(latest!.vaultUnlocked).toBe(false);
    expect(localStorage.getItem(SESSION_STORAGE_KEY)).toContain("token-pending");
  });

  it("falls back to a locked vault when auto-unlock fails but keeps the session", async () => {
    seedBundle();
    reconstructVaultKeyWithMasterPassword.mockRejectedValue(new Error("bad password"));
    renderProvider();
    await waitFor(() => expect(latest).not.toBeNull());

    await act(async () => {
      latest!.retainLoginMasterPasswordForAutoUnlock("wrong-password");
      latest!.applyAccessTokenResponse({
        access_token: "token-fail",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        user_id: USER_ID,
        token_type: "Bearer",
      });
    });

    await waitFor(() => {
      expect(reconstructVaultKeyWithMasterPassword).toHaveBeenCalled();
      expect(latest!.postLoginVaultUnlockPending).toBe(false);
      expect(hasPendingLoginMasterPassword()).toBe(false);
    });
    expect(latest!.vaultUnlocked).toBe(false);
    expect(latest!.accessToken).toBe("token-fail");
  });

  it("clearing the auth flow wipes the password from RAM without storage writes", async () => {
    renderProvider();
    await waitFor(() => expect(latest).not.toBeNull());

    const localSet = vi.spyOn(localStorage, "setItem");
    const sessionSet = vi.spyOn(sessionStorage, "setItem");
    const password = "cancel-me-now";

    await act(async () => {
      latest!.retainLoginMasterPasswordForAutoUnlock(password);
    });
    expect(hasPendingLoginMasterPassword()).toBe(true);

    await act(async () => {
      latest!.clearEmailLoginFlow();
    });

    expect(hasPendingLoginMasterPassword()).toBe(false);
    expect(latest!.postLoginVaultUnlockPending).toBe(false);
    for (const call of [...localSet.mock.calls, ...sessionSet.mock.calls]) {
      expect(String(call[0] ?? "").includes(password)).toBe(false);
      expect(String(call[1] ?? "").includes(password)).toBe(false);
    }
  });

  it("email-code style login without retain leaves the vault locked", async () => {
    seedBundle();
    renderProvider();
    await waitFor(() => expect(latest).not.toBeNull());

    await act(async () => {
      latest!.applyAccessTokenResponse({
        access_token: "token-otp",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        user_id: USER_ID,
        token_type: "Bearer",
      });
    });

    await waitFor(() => {
      expect(latest!.deviceTrustStatus).toBe("trusted");
    });
    expect(reconstructVaultKeyWithMasterPassword).not.toHaveBeenCalled();
    expect(latest!.vaultUnlocked).toBe(false);
    expect(hasPendingLoginMasterPassword()).toBe(false);
  });
});
