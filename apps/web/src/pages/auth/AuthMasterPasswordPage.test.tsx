import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  loginWithMasterPassword,
  completeLoginAfterEmailConfirm,
  navigate,
  getTwoFactorStatus,
  applyAccessTokenResponse,
  navigateAfterSession,
} = vi.hoisted(() => ({
  loginWithMasterPassword: vi.fn(),
  completeLoginAfterEmailConfirm: vi.fn(),
  navigate: vi.fn(),
  getTwoFactorStatus: vi.fn(),
  applyAccessTokenResponse: vi.fn(),
  navigateAfterSession: vi.fn(async () => {}),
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
    setTwoFactorAuthStateId: vi.fn(),
    applyAccessTokenResponse,
    clearEmailLoginFlow: vi.fn(),
  }),
}));

vi.mock("@okkey/crypto", () => ({
  initCrypto: vi.fn(async () => {}),
  deriveLoginKey: vi.fn(async () => new Uint8Array([9, 8, 7, 6])),
  wipeBytes: vi.fn(),
}));

vi.mock("@okkey/auth", () => ({
  AuthClient: class {
    getTwoFactorStatus = getTwoFactorStatus;
  },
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

import AuthMasterPasswordPage from "./AuthMasterPasswordPage";

const sessionDto = {
  access_token: "token-1",
  expires_at: "2099-01-01T00:00:00.000Z",
  user_id: "user-1",
  token_type: "Bearer",
};

describe("AuthMasterPasswordPage", () => {
  beforeEach(() => {
    loginWithMasterPassword.mockReset();
    completeLoginAfterEmailConfirm.mockReset();
    navigate.mockReset();
    getTwoFactorStatus.mockReset();
    applyAccessTokenResponse.mockReset();
    navigateAfterSession.mockClear();
    loginWithMasterPassword.mockResolvedValue({
      authStateId: "state-1",
      userExists: true,
      nextStep: "device_check",
    });
    completeLoginAfterEmailConfirm.mockResolvedValue(sessionDto);
    getTwoFactorStatus.mockResolvedValue({
      enabled: false,
      backupCodesRemaining: 0,
      backupCodesGeneratedAt: null,
      backupCodesExportedAt: null,
      enrollmentAllowed: true,
    });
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
    expect(getTwoFactorStatus).toHaveBeenCalledTimes(1);
  });

  it("shows the authenticator offer when enrollmentAllowed is true", async () => {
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

  it("skips the authenticator offer when enrollmentAllowed is false", async () => {
    getTwoFactorStatus.mockResolvedValue({
      enabled: false,
      backupCodesRemaining: 0,
      backupCodesGeneratedAt: null,
      backupCodesExportedAt: null,
      enrollmentAllowed: false,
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
      expect(applyAccessTokenResponse).toHaveBeenCalledWith(sessionDto);
    });
    expect(screen.queryByText("auth.masterPassword.totpOfferTitle")).not.toBeInTheDocument();
    expect(navigateAfterSession).toHaveBeenCalledTimes(1);
  });

  it("shows the offer when enrollmentAllowed is omitted (legacy servers)", async () => {
    getTwoFactorStatus.mockResolvedValue({
      enabled: false,
      backupCodesRemaining: 0,
      backupCodesGeneratedAt: null,
      backupCodesExportedAt: null,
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

    expect(await screen.findByText("auth.masterPassword.totpOfferTitle")).toBeInTheDocument();
  });
});
