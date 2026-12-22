import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetPublicDemoConfigCache,
  setPublicDemoConfigForTests,
} from "../../demo/publicDemoConfig";

const tryUnlockWithMasterPassword = vi.hoisted(() =>
  vi.fn(async (): Promise<{ ok: true } | { ok: false; reason: "rejected" }> => ({
    ok: false,
    reason: "rejected",
  })),
);

const prefsState = vi.hoisted(() => ({
  biometricEnabled: false,
  pinEnabled: false,
}));

const unwrapUnlockMaterialWithPin = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error("bad pin");
  }),
);

const readPinUnlockWrap = vi.hoisted(() =>
  vi.fn(() => ({
    crypto_version: 2,
    algorithm: "xchacha20poly1305",
    payload: "pin-wrap",
    meta: {},
  })),
);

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
    ensureVaultBundleForUnlock: vi.fn(async () => true),
    applyUnlockedSecrets: vi.fn(),
    hasVaultBundle: true,
    vaultUnlockBootstrapLoading: false,
    vaultUnlocked: false,
    touchActivity: vi.fn(),
    deviceTrustStatus: "trusted",
    clientUpgradeRequired: false,
  }),
}));

vi.mock("../../auth/vaultDevicePrefs", () => ({
  readVaultDevicePrefs: () => ({
    biometricEnabled: prefsState.biometricEnabled,
    pinEnabled: prefsState.pinEnabled,
  }),
}));

vi.mock("../../auth/vaultDeviceUnlockStore", () => ({
  readPinUnlockWrap: (...args: unknown[]) => readPinUnlockWrap(...args),
}));

vi.mock("@okkey/crypto", () => ({
  initCrypto: vi.fn(async () => {}),
  unwrapUnlockMaterialWithPin: (...args: unknown[]) => unwrapUnlockMaterialWithPin(...args),
  wipeBytes: vi.fn(),
}));

import { clearMasterPasswordFailures } from "../../auth/masterPasswordRateLimit";
import { clearPinFailures } from "../../auth/pinRateLimit";
import UnlockPasswordPage from "./UnlockPasswordPage";

describe("UnlockPasswordPage master password", () => {
  beforeEach(() => {
    prefsState.biometricEnabled = false;
    prefsState.pinEnabled = false;
    tryUnlockWithMasterPassword.mockClear();
    tryUnlockWithMasterPassword.mockResolvedValue({ ok: false, reason: "rejected" });
    clearMasterPasswordFailures("42");
    clearPinFailures("42");
    resetPublicDemoConfigCache();
    setPublicDemoConfigForTests({ status: "disabled" });
  });

  it("shows an incorrect-password error after one wrong attempt and keeps retry available", async () => {
    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );
    const password = await screen.findByLabelText("unlock.masterPassword");
    const submit = screen.getByRole("button", { name: "unlock.submit" });
    fireEvent.change(password, { target: { value: "wrong-password" } });
    fireEvent.click(submit);

    expect(await screen.findByText("unlock.errorIncorrectPassword")).toBeTruthy();
    expect(tryUnlockWithMasterPassword).toHaveBeenCalledTimes(1);
    expect(submit).toBeEnabled();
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

  it("links to account restore from the lock screen", async () => {
    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );
    const link = await screen.findByRole("link", { name: "unlock.forgotPassword" });
    expect(link.getAttribute("href")).toBe("/account/restore");
  });

  it("pre-fills and disables the master password when demo mode is enabled", async () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-master-pass" },
    });
    tryUnlockWithMasterPassword.mockResolvedValue({ ok: true });

    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );

    const input = (await screen.findByLabelText("unlock.masterPassword")) as HTMLInputElement;
    expect(input.value).toBe("demo-master-pass");
    expect(input).toBeDisabled();
    const demoAlert = screen.getByTestId("auth-demo-alert");
    expect(demoAlert).toBeInTheDocument();
    expect(demoAlert).toHaveClass("mt-4", "w-full");
    expect(demoAlert.textContent ?? "").not.toContain("demo-master-pass");
    const form = demoAlert.previousElementSibling;
    expect(form?.tagName).toBe("FORM");

    fireEvent.click(screen.getByRole("button", { name: "unlock.submit" }));
    await waitFor(() => {
      expect(tryUnlockWithMasterPassword).toHaveBeenCalledWith("demo-master-pass");
    });
  });

  it("keeps the master password editable with no demo alert when demo is disabled", async () => {
    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );

    const input = (await screen.findByLabelText("unlock.masterPassword")) as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input).not.toBeDisabled();
    expect(screen.queryByTestId("auth-demo-alert")).not.toBeInTheDocument();
  });
});

describe("UnlockPasswordPage PIN unlock", () => {
  beforeEach(() => {
    prefsState.biometricEnabled = false;
    prefsState.pinEnabled = true;
    tryUnlockWithMasterPassword.mockClear();
    unwrapUnlockMaterialWithPin.mockClear();
    unwrapUnlockMaterialWithPin.mockRejectedValue(new Error("bad pin"));
    readPinUnlockWrap.mockClear();
    readPinUnlockWrap.mockReturnValue({
      crypto_version: 2,
      algorithm: "xchacha20poly1305",
      payload: "pin-wrap",
      meta: {},
    });
    clearMasterPasswordFailures("42");
    clearPinFailures("42");
    resetPublicDemoConfigCache();
    setPublicDemoConfigForTests({ status: "disabled" });
  });

  it("locks PIN after five wrong attempts and still allows master-password unlock", async () => {
    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("unlock.pin")).toBeTruthy();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      unwrapUnlockMaterialWithPin.mockClear();
      const cells = Array.from({ length: 6 }, (_, index) =>
        document.querySelector<HTMLInputElement>(`input[name="unlock-pin-${index}"]`),
      );
      expect(cells.every((cell) => cell !== null)).toBe(true);
      for (const cell of cells) {
        fireEvent.change(cell!, { target: { value: String((attempt % 9) + 1) } });
      }
      // First entry auto-submits; later entries need the unlock button because
      // auto-submit stays off after the previous attempt finishes.
      if (attempt > 0) {
        fireEvent.click(screen.getByRole("button", { name: "unlock.submit" }));
      }
      await waitFor(() => {
        expect(unwrapUnlockMaterialWithPin).toHaveBeenCalledTimes(1);
      });
    }

    expect(await screen.findByText("unlock.pinLocked")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "unlock.useMasterPassword" }));
    expect(await screen.findByLabelText("unlock.masterPassword")).toBeTruthy();
    expect(tryUnlockWithMasterPassword).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("unlock.masterPassword"), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: "unlock.submit" }));
    await waitFor(() => {
      expect(tryUnlockWithMasterPassword).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps the demo master password when switching between PIN and password modes", async () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-master-pass" },
    });
    tryUnlockWithMasterPassword.mockResolvedValue({ ok: true });

    render(
      <MemoryRouter>
        <UnlockPasswordPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("unlock.pin")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "unlock.useMasterPassword" }));

    const input = (await screen.findByLabelText("unlock.masterPassword")) as HTMLInputElement;
    expect(input.value).toBe("demo-master-pass");
    expect(input).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "unlock.usePin" }));
    expect(await screen.findByText("unlock.pin")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "unlock.useMasterPassword" }));
    const again = (await screen.findByLabelText("unlock.masterPassword")) as HTMLInputElement;
    expect(again.value).toBe("demo-master-pass");

    fireEvent.click(screen.getByRole("button", { name: "unlock.submit" }));
    await waitFor(() => {
      expect(tryUnlockWithMasterPassword).toHaveBeenCalledWith("demo-master-pass");
    });
  });
});
