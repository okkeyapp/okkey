/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getExtensionBiometricUnlockCapability = vi.hoisted(() =>
  vi.fn(async () => ({ status: "unsupported" as const, code: "unsupported" as const })),
);

const prefs = vi.hoisted(() => ({
  lockOnDeviceSleep: false,
  lockOnPopupClose: false,
  clipboardClearSeconds: 0,
  requireReauthZones: [] as string[],
  pinEnabled: false,
  biometricEnabled: false,
  idleLockSeconds: 3600,
}));

vi.mock("@okkey/vault", () => ({
  CLIPBOARD_CLEAR_OPTIONS_SECONDS: [0, 15, 30],
  IDLE_LOCK_OPTIONS_SECONDS: [60, 900, 3600],
  vaultIdleLockMsFromServerSeconds: (seconds: number) => seconds * 1000,
}));

vi.mock("../../lib/extensionBiometricUnlock", () => ({
  getExtensionBiometricUnlockCapability,
  setupExtensionBiometricUnlock: vi.fn(async () => ({ ok: true })),
  disableExtensionBiometricUnlock: vi.fn(async () => {}),
  biometricErrorMessageKey: (code: string) =>
    `web.settingsPopup.vault.biometric.error.${code}`,
}));

vi.mock("../../lib/extensionVaultSession", () => ({
  readExtensionDevicePrefs: vi.fn(async () => ({ ...prefs })),
  patchExtensionDevicePrefs: vi.fn(async (_userId: string, patch: Partial<typeof prefs>) => {
    Object.assign(prefs, patch);
    return { ...prefs };
  }),
  readExtensionThemePreference: vi.fn(async () => ({
    theme: "auto",
    accent: "a2",
    accentTint: "1",
  })),
  writeExtensionThemePreference: vi.fn(async () => {}),
}));

vi.mock("../../lib/extensionDeviceUnlockStore", () => ({
  writeExtensionPinUnlockWrap: vi.fn(async () => {}),
}));

vi.mock("../../lib/applyExtensionTheme", () => ({
  applyExtensionStoredTheme: vi.fn(async () => {}),
}));

vi.mock("../../lib/deepLinks", () => ({
  buildSettingsMainDeepLink: () => "https://app.test/settings",
  buildWorkspaceSettingsDeepLink: () => "https://app.test/workspace",
  openWebDeepLink: vi.fn(),
}));

vi.mock("../../lib/httpAuthSetting", () => ({
  readHttpBasicAuthEnabled: vi.fn(async () => false),
  writeHttpBasicAuthEnabled: vi.fn(async () => {}),
}));

vi.mock("@okkey/vault-ui", () => ({
  GeneratorExternalLinkIcon: () => null,
  SetupPinPopup: () => null,
}));

vi.mock("@okkey/crypto", () => ({
  wrapUnlockMaterialWithPin: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { ExtensionDeviceSettingsPanel } from "./ExtensionDeviceSettingsPanel";

const t = (key: string) => key;

describe("ExtensionDeviceSettingsPanel biometric capability gate", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    prefs.biometricEnabled = false;
    prefs.pinEnabled = false;
    getExtensionBiometricUnlockCapability.mockReset();
    getExtensionBiometricUnlockCapability.mockResolvedValue({
      status: "unsupported",
      code: "unsupported",
    });
  });

  it("disables the biometric switch when capability is not ready and keeps PIN usable", async () => {
    render(
      <ExtensionDeviceSettingsPanel
        userId="user-1"
        webBaseUrl="https://app.test"
        secrets={{ vaultKey: new Uint8Array(32).fill(1), passwordShareC: new Uint8Array(32).fill(2) }}
        idleLockMs={3_600_000}
        onIdleLockMsChange={vi.fn()}
        onBack={vi.fn()}
        t={t}
      />,
    );

    fireEvent.click(screen.getByText("web.settingsPopup.deviceSettings.unlock"));

    await waitFor(() => {
      expect(getExtensionBiometricUnlockCapability).toHaveBeenCalled();
    });

    const switches = await screen.findAllByRole("switch");
    expect((switches[0] as HTMLButtonElement).disabled).toBe(true);
    expect((switches[1] as HTMLButtonElement).disabled).toBe(false);
    expect(
      await screen.findByText("web.settingsPopup.vault.biometric.error.unsupported"),
    ).toBeTruthy();
  });

  it("enables the biometric switch when capability is ready", async () => {
    getExtensionBiometricUnlockCapability.mockResolvedValue({ status: "ready" });
    render(
      <ExtensionDeviceSettingsPanel
        userId="user-1"
        webBaseUrl="https://app.test"
        secrets={{ vaultKey: new Uint8Array(32).fill(1), passwordShareC: new Uint8Array(32).fill(2) }}
        idleLockMs={3_600_000}
        onIdleLockMsChange={vi.fn()}
        onBack={vi.fn()}
        t={t}
      />,
    );

    fireEvent.click(screen.getByText("web.settingsPopup.deviceSettings.unlock"));

    await waitFor(() => {
      expect(getExtensionBiometricUnlockCapability).toHaveBeenCalled();
    });

    const switches = await screen.findAllByRole("switch");
    expect((switches[0] as HTMLButtonElement).disabled).toBe(false);
    expect((switches[1] as HTMLButtonElement).disabled).toBe(false);
  });
});
