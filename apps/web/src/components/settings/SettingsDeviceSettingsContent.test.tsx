/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getBiometricUnlockCapability = vi.hoisted(() =>
  vi.fn(async () => ({ status: "unsupported" as const, code: "unsupported" as const })),
);
const prefsState = vi.hoisted(() => ({
  lockOnDeviceSleep: false,
  lockOnPopupClose: false,
  clipboardClearSeconds: 0,
  requireReauthZones: [] as string[],
  pinEnabled: false,
  biometricEnabled: false,
  idleLockSeconds: 900,
}));

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({
    userId: "user-1",
    vaultKey: new Uint8Array(32).fill(1),
    passwordShareC: new Uint8Array(32).fill(2),
    vaultIdleLockMs: 900_000,
    setVaultIdleLockMs: vi.fn(),
  }),
}));

vi.mock("../../auth/vaultDevicePrefs", () => ({
  CLIPBOARD_CLEAR_OPTIONS_SECONDS: [0, 15, 30],
  IDLE_LOCK_OPTIONS_SECONDS: [60, 900],
  readVaultDevicePrefs: () => ({ ...prefsState }),
  patchVaultDevicePrefs: (_userId: string, patch: Partial<typeof prefsState>) => {
    Object.assign(prefsState, patch);
    return { ...prefsState };
  },
}));

vi.mock("../../auth/vaultIdleLockMs", () => ({
  vaultIdleLockMsFromServerSeconds: (seconds: number) => seconds * 1000,
}));

vi.mock("../../auth/vaultDeviceUnlockStore", () => ({
  writePinUnlockWrap: vi.fn(),
}));

vi.mock("../../auth/biometricUnlock", () => ({
  getBiometricUnlockCapability,
  setupBiometricUnlock: vi.fn(async () => ({ ok: true })),
  disableBiometricUnlock: vi.fn(),
  biometricErrorMessageKey: (code: string) =>
    `web.settingsPopup.vault.biometric.error.${code}`,
}));

vi.mock("../../theme/accentSemanticTint", () => ({
  readAccentTintEnabled: () => true,
  writeAccentTintEnabled: vi.fn(),
}));

vi.mock("../../theme/applyTheme", () => ({
  applyStoredTheme: vi.fn(),
  readStoredThemePreference: () => "auto",
}));

vi.mock("../../theme/pageBackgroundGradients", () => ({
  PAGE_BACKGROUND_GRADIENT_LIGHT: "linear-gradient(white, white)",
}));

vi.mock("@okkey/crypto", () => ({
  wrapUnlockMaterialWithPin: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("./SetupPinPopup", () => ({
  default: () => null,
}));

import SettingsDeviceSettingsContent from "./SettingsDeviceSettingsContent";

const t = (key: string) => key;

describe("SettingsDeviceSettingsContent biometric capability gate", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    prefsState.biometricEnabled = false;
    prefsState.pinEnabled = false;
    getBiometricUnlockCapability.mockReset();
    getBiometricUnlockCapability.mockResolvedValue({
      status: "unsupported",
      code: "unsupported",
    });
  });

  it("disables the biometric switch when capability is not ready and keeps PIN usable", async () => {
    render(<SettingsDeviceSettingsContent t={t} page="unlock" />);

    await waitFor(() => {
      expect(getBiometricUnlockCapability).toHaveBeenCalled();
    });

    const switches = await screen.findAllByRole("switch");
    // Biometric first, PIN second on the unlock page.
    expect(switches[0]).toBeDisabled();
    expect(switches[1]).toBeEnabled();
    expect(
      await screen.findByText("web.settingsPopup.vault.biometric.error.unsupported"),
    ).toBeTruthy();
  });

  it("enables the biometric switch when capability is ready", async () => {
    getBiometricUnlockCapability.mockResolvedValue({ status: "ready" });
    render(<SettingsDeviceSettingsContent t={t} page="unlock" />);

    await waitFor(() => {
      expect(getBiometricUnlockCapability).toHaveBeenCalled();
    });

    const switches = await screen.findAllByRole("switch");
    expect(switches[0]).toBeEnabled();
    expect(switches[1]).toBeEnabled();
  });
});
