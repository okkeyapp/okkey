import { render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { navigate, getStatus } = vi.hoisted(() => ({
  navigate: vi.fn(),
  getStatus: vi.fn(),
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useNavigate: () => navigate,
  };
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
    authClient: {
      startEmailLogin: vi.fn(),
      discoverLoginMethods: vi.fn(),
    },
    setEmailChallenge: vi.fn(),
    setRegistrationAuthStateId: vi.fn(),
    updateLocalProfile: vi.fn(),
  }),
}));

vi.mock("../../setup/setupApi", () => ({
  createSetupApiClient: () => ({
    getStatus,
  }),
}));

vi.mock("../../workspace/planEntitlements", async () => {
  const actual = await vi.importActual<typeof import("../../workspace/planEntitlements")>(
    "../../workspace/planEntitlements",
  );
  return {
    ...actual,
    webDeploymentMode: () => "self_hosted" as const,
  };
});

import AuthEmailPage from "./AuthEmailPage";
import { SETUP_PATH } from "../../routes/paths";

describe("AuthEmailPage setup redirect", () => {
  beforeEach(() => {
    navigate.mockReset();
    getStatus.mockReset();
  });

  it("redirects to /setup when self-hosted setup is still required", async () => {
    getStatus.mockResolvedValue({ required: true, deployment_mode: "self_hosted" });
    render(
      <MemoryRouter>
        <AuthEmailPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(getStatus).toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledWith(SETUP_PATH, { replace: true });
    });
  });

  it("stays on the email page when setup is not required", async () => {
    getStatus.mockResolvedValue({ required: false, deployment_mode: "self_hosted" });
    render(
      <MemoryRouter>
        <AuthEmailPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(getStatus).toHaveBeenCalled();
    });
    expect(navigate).not.toHaveBeenCalled();
  });
});
