import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetPublicDemoConfigCache,
  setPublicDemoConfigForTests,
} from "../../demo/publicDemoConfig";

const {
  loginWithMasterPassword,
  completeLoginAfterEmailConfirm,
  navigate,
  applyAccessTokenResponse,
  navigateAfterSession,
  decideTotpEnrollmentOffer,
  retainLoginMasterPasswordForAutoUnlock,
  clearLoginMasterPasswordForAutoUnlock,
  setTwoFactorAuthStateId,
} = vi.hoisted(() => ({
  loginWithMasterPassword: vi.fn(),
  completeLoginAfterEmailConfirm: vi.fn(),
  navigate: vi.fn(),
  applyAccessTokenResponse: vi.fn(),
  navigateAfterSession: vi.fn(async () => {}),
  decideTotpEnrollmentOffer: vi.fn(),
  retainLoginMasterPasswordForAutoUnlock: vi.fn(),
  clearLoginMasterPasswordForAutoUnlock: vi.fn(),
  setTwoFactorAuthStateId: vi.fn(),
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return { ...actual, useNavigate: () => navigate };
});

vi.mock("../../locale/LocaleContext", () => ({
  useLocale: () => ({
    locale: "en" as const,
    setLocale: () => {},
    t: (key: string) => key,
  }),
}));

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({
    authClient: { loginWithMasterPassword, completeLoginAfterEmailConfirm },
    pendingEmail: "ada@example.com",
    emailChallengeId: "challenge-1",
    setTwoFactorAuthStateId,
    applyAccessTokenResponse,
    clearEmailLoginFlow: vi.fn(),
    retainLoginMasterPasswordForAutoUnlock,
    clearLoginMasterPasswordForAutoUnlock,
  }),
}));

vi.mock("@okkey/crypto", () => ({
  initCrypto: vi.fn(async () => {}),
  deriveLoginKey: vi.fn(async () => new Uint8Array([9, 8, 7, 6])),
  wipeBytes: vi.fn(),
}));

vi.mock("../../api/client", () => ({
  createAuthenticatedCoreClient: () => ({
    getHttpClient: () => ({}),
  }),
}));

vi.mock("../../auth/completeExtensionAuthHandoff", () => ({
  completeExtensionAuthHandoffIfPending: vi.fn(async () => false),
}));

vi.mock("../../auth/capsuleReturnUrl", () => ({
  consumeCapsuleReturnUrl: () => null,
}));

vi.mock("../../auth/redirectAfterLogin", () => ({
  navigateAfterSession,
}));

vi.mock("../../auth/localVaultBundle", () => ({
  clearPendingVaultBundle: vi.fn(),
}));

vi.mock("../../auth/loginMethodStorage", () => ({
  writeLastLoginMethodHint: vi.fn(),
}));

vi.mock("./totpEnrollmentOffer", () => ({
  decideTotpEnrollmentOffer,
}));

import AuthMasterPasswordPage from "./AuthMasterPasswordPage";

const sessionDto = {
  access_token: "token-1",
  expires_at: "2099-01-01T00:00:00.000Z",
  user_id: "user-1",
  token_type: "Bearer",
};

describe("AuthMasterPasswordPage", () => {
  beforeEach(() => {
    resetPublicDemoConfigCache();
    setPublicDemoConfigForTests({ status: "disabled" });
    loginWithMasterPassword.mockReset();
    completeLoginAfterEmailConfirm.mockReset();
    navigate.mockReset();
    applyAccessTokenResponse.mockReset();
    navigateAfterSession.mockClear();
    decideTotpEnrollmentOffer.mockReset();
    retainLoginMasterPasswordForAutoUnlock.mockReset();
    clearLoginMasterPasswordForAutoUnlock.mockReset();
    setTwoFactorAuthStateId.mockReset();
    loginWithMasterPassword.mockResolvedValue({
      authStateId: "state-1",
      userExists: true,
      nextStep: "device_check",
    });
    completeLoginAfterEmailConfirm.mockResolvedValue(sessionDto);
    decideTotpEnrollmentOffer.mockResolvedValue("show");
  });

  it("sends the login key and never the master password", async () => {
    const masterPassword = "correct horse battery";
    render(
      <MemoryRouter>
        <AuthMasterPasswordPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText("auth.masterPassword.label"), {
      target: { value: masterPassword },
    });
    fireEvent.click(screen.getByRole("button", { name: "auth.masterPassword.submit" }));

    await screen.findByText("auth.masterPassword.totpOfferTitle");
    expect(loginWithMasterPassword).toHaveBeenCalledTimes(1);
    const body = loginWithMasterPassword.mock.calls[0]?.[0] as { email: string; loginKey: string };
    expect(Object.keys(body).sort()).toEqual(["email", "loginKey"]);
    expect(body.email).toBe("ada@example.com");
    expect(body.loginKey.length).toBeGreaterThan(0);
    expect(JSON.stringify(body).includes(masterPassword)).toBe(false);
    expect(completeLoginAfterEmailConfirm).toHaveBeenCalledWith("state-1", "device_check");
    expect(decideTotpEnrollmentOffer).toHaveBeenCalledWith("token-1", "user-1");
    expect(retainLoginMasterPasswordForAutoUnlock).toHaveBeenCalledWith(masterPassword);
  });

  it("retains the master password when login continues to 2FA", async () => {
    loginWithMasterPassword.mockResolvedValue({
      authStateId: "state-2fa",
      userExists: true,
      nextStep: "two_factor",
    });

    render(
      <MemoryRouter>
        <AuthMasterPasswordPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText("auth.masterPassword.label"), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: "auth.masterPassword.submit" }));

    await waitFor(() => {
      expect(retainLoginMasterPasswordForAutoUnlock).toHaveBeenCalledWith("correct horse battery");
    });
    expect(setTwoFactorAuthStateId).toHaveBeenCalledWith("state-2fa");
    expect(navigate).toHaveBeenCalled();
    expect(completeLoginAfterEmailConfirm).not.toHaveBeenCalled();
    expect(clearLoginMasterPasswordForAutoUnlock).not.toHaveBeenCalled();
  });

  it("clears a retained password when login fails", async () => {
    loginWithMasterPassword.mockRejectedValue(new Error("nope"));

    render(
      <MemoryRouter>
        <AuthMasterPasswordPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText("auth.masterPassword.label"), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: "auth.masterPassword.submit" }));

    await waitFor(() => {
      expect(clearLoginMasterPasswordForAutoUnlock).toHaveBeenCalled();
    });
    expect(retainLoginMasterPasswordForAutoUnlock).not.toHaveBeenCalled();
  });

  it("shows the authenticator offer when enrollment is allowed", async () => {
    render(
      <MemoryRouter>
        <AuthMasterPasswordPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText("auth.masterPassword.label"), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: "auth.masterPassword.submit" }));

    expect(await screen.findByText("auth.masterPassword.totpOfferTitle")).toBeInTheDocument();
    expect(applyAccessTokenResponse).not.toHaveBeenCalled();
    expect(navigateAfterSession).not.toHaveBeenCalled();
  });

  it("skips the authenticator offer when enrollment is disallowed", async () => {
    decideTotpEnrollmentOffer.mockResolvedValue("skip");

    render(
      <MemoryRouter>
        <AuthMasterPasswordPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText("auth.masterPassword.label"), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: "auth.masterPassword.submit" }));

    await waitFor(() => {
      expect(applyAccessTokenResponse).toHaveBeenCalledWith(sessionDto);
    });
    expect(screen.queryByText("auth.masterPassword.totpOfferTitle")).not.toBeInTheDocument();
    expect(navigateAfterSession).toHaveBeenCalledTimes(1);
  });

  it("pre-fills and disables the master password when demo mode is enabled", async () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-master-pass" },
    });
    decideTotpEnrollmentOffer.mockResolvedValue("skip");

    render(
      <MemoryRouter>
        <AuthMasterPasswordPage />
      </MemoryRouter>,
    );

    const input = screen.getByLabelText("auth.masterPassword.label") as HTMLInputElement;
    expect(input.value).toBe("demo-master-pass");
    expect(input).toBeDisabled();
    const demoAlert = screen.getByTestId("auth-demo-alert");
    expect(demoAlert).toBeInTheDocument();
    expect(demoAlert).toHaveClass("mt-4", "w-full");
    expect(demoAlert.className).not.toMatch(/\bfixed\b/);
    const form = demoAlert.previousElementSibling;
    expect(form?.tagName).toBe("FORM");

    fireEvent.click(screen.getByRole("button", { name: "auth.masterPassword.submit" }));

    await waitFor(() => {
      expect(loginWithMasterPassword).toHaveBeenCalledTimes(1);
    });
    const body = loginWithMasterPassword.mock.calls[0]?.[0] as { email: string; loginKey: string };
    expect(body.email).toBe("ada@example.com");
    expect(JSON.stringify(body).includes("demo-master-pass")).toBe(false);
    expect(applyAccessTokenResponse).toHaveBeenCalledWith(sessionDto);
  });

  it("keeps the master password editable with no demo alert when demo is disabled", () => {
    render(
      <MemoryRouter>
        <AuthMasterPasswordPage />
      </MemoryRouter>,
    );

    const input = screen.getByLabelText("auth.masterPassword.label") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input).not.toBeDisabled();
    expect(screen.queryByTestId("auth-demo-alert")).not.toBeInTheDocument();
  });
});
