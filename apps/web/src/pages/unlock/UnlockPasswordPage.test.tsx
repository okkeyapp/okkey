import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const tryUnlockWithMasterPassword = vi.hoisted(() =>
  vi.fn(async () => ({ ok: false as const, reason: "rejected" as const })),
);
const applyUnlockedSecrets = vi.hoisted(() => vi.fn());
const ensureVaultBundleForUnlock = vi.hoisted(() => vi.fn(async () => true));
const tryUnlockWithBiometrics = vi.hoisted(() =>
  vi.fn(async () => ({ ok: false as const, code: "cancelled" as const })),
);
const prefsState = vi.hoisted(() => ({
  biometricEnabled: false,
  pinEnabled: false,
}));

vi.mock("../../locale/LocaleContext", () => ({
  useLocale: () => ({
    locale: "en" as const,
    setLocale: () => {},
    t: (key: string) => key,
  }),
}));

vi.mock("../../api/client", () => ({
  createAuthenticatedCoreClient: () => ({
    getVaultUnlockAttemptStatus: vi.fn(async () => ({ locked: false, remaining_ms: 0 })),
    reportVaultUnlockFailure: vi.fn(async () => ({ recorded: false, locked: false, remaining_ms: 0 })),
  }),
}));

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({
    accessToken: "token",
    userId: "42",
    profile: { email: "ada@example.com", firstName: "Ada", lastName: "Lovelace" },
    logout: vi.fn(),
    tryUnlockWithMasterPassword,
    ensureVaultBundleForUnlock,
    applyUnlockedSecrets,
    hasVaultBundle: true,
    vaultUnlockBootstrapLoading: false,
    vaultUnlocked: false,
    touchActivity: vi.fn(),
    deviceTrustStatus: "trusted",
  }),
}));

vi.mock("../../auth/vaultDevicePrefs", () => ({
  readVaultDevicePrefs: () => ({
    biometricEnabled: prefsState.biometricEnabled,
    pinEnabled: prefsState.pinEnabled,
  }),
}));

vi.mock("../../auth/biometricUnlock", () => ({
  tryUnlockWithBiometrics,
  biometricErrorMessageKey: (code: string) =>
    `web.settingsPopup.vault.biometric.error.${code === "cancelled" ? "cancelled" : code}`,
}));

vi.mock("../../auth/vaultDeviceUnlockStore", () => ({
  readPinUnlockWrap: vi.fn(() => null),
}));

vi.mock("@okkey/crypto", () => ({
  initCrypto: vi.fn(async () => {}),
  unwrapUnlockMaterialWithPin: vi.fn(),
  wipeBytes: vi.fn(),
}));

import { clearMasterPasswordFailures } from "../../auth/masterPasswordRateLimit";
import UnlockPasswordPage from "./UnlockPasswordPage";

describe("UnlockPasswordPage master password", () => {
  beforeEach(() => {
    prefsState.biometricEnabled = false;
    prefsState.pinEnabled = false;
    tryUnlockWithMasterPassword.mockClear();
    tryUnlockWithMasterPassword.mockResolvedValue({ ok: false, reason: "rejected" });
    tryUnlockWithBiometrics.mockReset();
    tryUnlockWithBiometrics.mockResolvedValue({ ok: false, code: "cancelled" });
    applyUnlockedSecrets.mockClear();
    ensureVaultBundleForUnlock.mockClear();
    clearMasterPasswordFailures("42");
  });

  it("limits repeated wrong master passwords", async () => {
    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );
    const password = await screen.findByLabelText("unlock.masterPassword");
    const submit = screen.getByRole("button", { name: "unlock.submit" });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      fireEvent.change(password, { target: { value: "wrong-password" } });
      fireEvent.click(submit);
      await waitFor(() => {
        expect(tryUnlockWithMasterPassword).toHaveBeenCalledTimes(attempt + 1);
      });
    }
    await waitFor(() => {
      expect(screen.getByText(/attempt|locked|limit/i)).toBeTruthy();
    });
  });
});

describe("UnlockPasswordPage biometric lock-screen fallback", () => {
  beforeEach(() => {
    prefsState.biometricEnabled = true;
    prefsState.pinEnabled = true;
    tryUnlockWithMasterPassword.mockClear();
    tryUnlockWithBiometrics.mockReset();
    tryUnlockWithBiometrics.mockResolvedValue({ ok: false, code: "cancelled" });
    applyUnlockedSecrets.mockClear();
    ensureVaultBundleForUnlock.mockClear();
    clearMasterPasswordFailures("42");
  });

  it("keeps PIN and master password available when biometrics are cancelled", async () => {
    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("web.settingsPopup.vault.biometric.error.cancelled")).toBeTruthy();
    expect(screen.getByText("unlock.pin")).toBeTruthy();
    expect(screen.getByText("unlock.useMasterPassword")).toBeTruthy();
    expect(applyUnlockedSecrets).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("unlock.useMasterPassword"));
    expect(await screen.findByLabelText("unlock.masterPassword")).toBeTruthy();
    expect(screen.getByText("unlock.usePin")).toBeTruthy();
  });

  it("falls back to master password when biometrics fail and PIN is disabled", async () => {
    prefsState.pinEnabled = false;
    tryUnlockWithBiometrics.mockResolvedValue({ ok: false, code: "failed" });
    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );
    expect(await screen.findByLabelText("unlock.masterPassword")).toBeTruthy();
    expect(screen.getByText("web.settingsPopup.vault.biometric.error.failed")).toBeTruthy();
    expect(screen.queryByText("unlock.pin")).toBeNull();
    expect(applyUnlockedSecrets).not.toHaveBeenCalled();
  });
});

describe("UnlockPasswordPage offline biometric unlock", () => {
  beforeEach(() => {
    prefsState.biometricEnabled = true;
    prefsState.pinEnabled = false;
    tryUnlockWithMasterPassword.mockClear();
    tryUnlockWithBiometrics.mockReset();
    applyUnlockedSecrets.mockClear();
    ensureVaultBundleForUnlock.mockClear();
    clearMasterPasswordFailures("42");
  });

  it("applies local biometric unlock without master-password or vault-bundle network paths", async () => {
    const vaultKey = new Uint8Array([1, 2, 3]);
    const passwordShareC = new Uint8Array([4, 5, 6]);
    tryUnlockWithBiometrics.mockResolvedValue({
      ok: true,
      vaultKey,
      passwordShareC,
    });
    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(applyUnlockedSecrets).toHaveBeenCalledTimes(1);
    });
    expect(applyUnlockedSecrets).toHaveBeenCalledWith(vaultKey, passwordShareC);
    expect(tryUnlockWithBiometrics).toHaveBeenCalledWith("42");
    expect(tryUnlockWithMasterPassword).not.toHaveBeenCalled();
    expect(ensureVaultBundleForUnlock).not.toHaveBeenCalled();
  });
});
