import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetPublicDemoConfigCache,
  setPublicDemoConfigForTests,
} from "../../demo/publicDemoConfig";

const { navigate, startEmailLogin, discoverLoginMethods, setEmailChallenge, updateLocalProfile } =
  vi.hoisted(() => ({
    navigate: vi.fn(),
    startEmailLogin: vi.fn(),
    discoverLoginMethods: vi.fn(),
    setEmailChallenge: vi.fn(),
    updateLocalProfile: vi.fn(),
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
    authClient: { startEmailLogin, discoverLoginMethods },
    setEmailChallenge,
    setRegistrationAuthStateId: vi.fn(),
    updateLocalProfile,
  }),
}));

vi.mock("../../workspace/planEntitlements", () => ({
  webDeploymentMode: () => "saas",
  webPlanEntitlementOptions: () => undefined,
}));

vi.mock("@okkey-enterprise/external-signin", () => ({
  default: { SignInWithSsoSlot: null },
}));

vi.mock("../../auth/loginMethodStorage", () => ({
  readLastLoginMethodHint: () => null,
  writePendingLoginDiscover: vi.fn(),
}));

vi.mock("../../auth/pendingInviteStorage", () => ({
  readPendingInviteToken: () => null,
}));

vi.mock("../../auth/capsuleReturnUrl", () => ({
  storeCapsuleReturnUrl: vi.fn(),
}));

vi.mock("../../setup/setupApi", () => ({
  createSetupApiClient: () => ({
    getStatus: vi.fn(async () => ({ required: false, deployment_mode: "saas" })),
  }),
}));

import AuthEmailPage from "./AuthEmailPage";

describe("AuthEmailPage demo mode", () => {
  beforeEach(() => {
    resetPublicDemoConfigCache();
    navigate.mockReset();
    startEmailLogin.mockReset();
    discoverLoginMethods.mockReset();
    setEmailChallenge.mockReset();
    updateLocalProfile.mockReset();
    startEmailLogin.mockResolvedValue({
      challengeId: "challenge-1",
      resendAvailableAt: null,
      emailDeliverable: false,
    });
  });

  it("pre-fills and disables email when demo mode is enabled, then submits", async () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-master" },
    });

    render(
      <MemoryRouter initialEntries={["/auth/email?method=email"]}>
        <AuthEmailPage />
      </MemoryRouter>,
    );

    const input = screen.getByLabelText("auth.email.labelEmail") as HTMLInputElement;
    expect(input.value).toBe("demo@example.com");
    expect(input).toBeDisabled();
    const demoAlert = screen.getByTestId("auth-demo-alert");
    expect(demoAlert).toBeInTheDocument();
    expect(demoAlert).toHaveClass("mt-4", "w-full");
    expect(demoAlert.className).not.toMatch(/\bfixed\b/);
    expect(screen.getByText("auth.demo.alertTitle")).toBeInTheDocument();
    expect(screen.getByText("auth.demo.alertBody")).toBeInTheDocument();
    const form = demoAlert.previousElementSibling;
    expect(form?.tagName).toBe("FORM");

    fireEvent.click(screen.getByRole("button", { name: "auth.email.submit" }));

    await waitFor(() => {
      expect(startEmailLogin).toHaveBeenCalledWith("demo@example.com", "en", {});
    });
    expect(setEmailChallenge).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith("/auth/master-password", { replace: true });
  });

  it("keeps email editable with no demo alert when demo mode is disabled", async () => {
    setPublicDemoConfigForTests({ status: "disabled" });

    render(
      <MemoryRouter initialEntries={["/auth/email?method=email"]}>
        <AuthEmailPage />
      </MemoryRouter>,
    );

    const input = screen.getByLabelText("auth.email.labelEmail") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input).not.toBeDisabled();
    expect(screen.queryByTestId("auth-demo-alert")).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "user@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "auth.email.submit" }));

    await waitFor(() => {
      expect(startEmailLogin).toHaveBeenCalledWith("user@example.com", "en", {});
    });
  });
});
