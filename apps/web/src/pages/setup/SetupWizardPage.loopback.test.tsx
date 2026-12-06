import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
      completeRegistration: vi.fn(),
    },
    applyAccessTokenResponse: vi.fn(),
    lockVault: vi.fn(),
    updateLocalProfile: vi.fn(),
    setRegistrationAuthStateId: vi.fn(),
    clearEmailLoginFlow: vi.fn(),
    saveVaultBundle: vi.fn(),
  }),
}));

vi.mock("@okkey/crypto", () => ({
  initCrypto: vi.fn(async () => {}),
  buildRegistrationCryptoArtifacts: vi.fn(),
  registrationArtifactsToWire: vi.fn(),
  generateRecoverySecret: vi.fn(),
  recoveryPossessionPublicKey: vi.fn(),
  wrapVaultKeyWithRecoverySecret: vi.fn(),
  wipeBytes: vi.fn(),
  deriveLoginKey: vi.fn(),
}));

vi.mock("@okkey/vault", () => ({
  persistSplitKeyShareWrapKey: vi.fn(async () => undefined),
  clearSplitKeyShareWrapKey: vi.fn(async () => undefined),
}));

vi.mock("../../api/client", async () => {
  const { ApiClient } = await import("@okkey/api");
  const { getApiBaseUrl, resolveApiBaseUrl } = await import("../../api/apiBaseUrl");
  const { readStoredLocale } = await import("../../locale/localeStorage");
  return {
    getApiBaseUrl,
    resolveApiBaseUrl,
    createPublicApiClient: () =>
      new ApiClient({
        baseUrl: getApiBaseUrl(),
        defaultHeaders: { "Accept-Language": readStoredLocale() },
      }),
    createAuthSdk: vi.fn(),
    createAuthenticatedCoreClient: () => ({
      enrollAccountRecoveryKey: vi.fn(),
      ackAccountRecoveryKeyExport: vi.fn(),
    }),
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(() => "toast"),
    dismiss: vi.fn(),
  },
}));

import { getApiBaseUrl } from "../../api/apiBaseUrl";
import SetupWizardPage from "./SetupWizardPage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubPageHost(hostname: "localhost" | "127.0.0.1") {
  vi.stubGlobal("location", {
    ...window.location,
    hostname,
    host: `${hostname}:8080`,
    origin: `http://${hostname}:8080`,
    href: `http://${hostname}:8080/setup`,
    protocol: "http:",
    port: "8080",
  });
}

describe("SetupWizardPage loopback hosts", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    delete window.__OKKEY_RUNTIME__;
  });

  afterEach(() => {
    delete window.__OKKEY_RUNTIME__;
    vi.unstubAllGlobals();
  });

  it("shows the setup wizard when the page is 127.0.0.1 and apiBaseUrl is localhost", async () => {
    stubPageHost("127.0.0.1");
    window.__OKKEY_RUNTIME__ = { apiBaseUrl: "http://localhost:4000" };
    expect(getApiBaseUrl()).toBe("http://127.0.0.1:4000");

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toBe("http://127.0.0.1:4000/public/setup/status");
      return jsonResponse({ required: true, deployment_mode: "self_hosted" });
    });

    render(
      <MemoryRouter initialEntries={["/setup"]}>
        <Routes>
          <Route path="/setup" element={<SetupWizardPage />} />
          <Route path="/auth/email" element={<div data-testid="auth-email-fallback">Welcome</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("setup-code-input")).toBeTruthy();
    expect(screen.queryByTestId("auth-email-fallback")).toBeNull();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
  });

  it("shows the setup wizard when the page and apiBaseUrl both use localhost", async () => {
    stubPageHost("localhost");
    window.__OKKEY_RUNTIME__ = { apiBaseUrl: "http://localhost:4000" };
    expect(getApiBaseUrl()).toBe("http://localhost:4000");

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toBe("http://localhost:4000/public/setup/status");
      return jsonResponse({ required: true, deployment_mode: "self_hosted" });
    });

    render(
      <MemoryRouter initialEntries={["/setup"]}>
        <Routes>
          <Route path="/setup" element={<SetupWizardPage />} />
          <Route path="/auth/email" element={<div data-testid="auth-email-fallback">Welcome</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("setup-code-input")).toBeTruthy();
    expect(screen.queryByTestId("auth-email-fallback")).toBeNull();
  });
});
