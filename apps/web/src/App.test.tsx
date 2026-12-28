import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import {
  PROFILE_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  VAULT_UNLOCK_TAB_KEY,
} from "./auth/storageKeys";
import {
  ACCOUNT_LOCK_PATH,
  ACCOUNT_NEW_PATH,
  ACCOUNT_RESTORE_PATH,
  AUTH_EMAIL_PATH,
  AUTH_OTP_PATH,
  DEFAULT_AUTHENTICATED_PATH,
  DEV_UI_BASE_PATH,
} from "./routes/paths";
import { applyStoredTheme } from "./theme/applyTheme";

function renderWithRouter(ui: ReactElement, initialEntries: string[]) {
  return render(<MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>);
}

function seedBearerSession() {
  const payload = JSON.stringify({
    access_token: "test-token",
    user_id: "1156820912149601",
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  if (typeof localStorage?.setItem === "function") {
    localStorage.setItem(SESSION_STORAGE_KEY, payload);
  } else {
    sessionStorage.setItem(SESSION_STORAGE_KEY, payload);
  }
}

function clearBearerAndSession() {
  sessionStorage.clear();
  if (typeof localStorage?.removeItem === "function") {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  }
}

describe("App", () => {
  beforeEach(() => {
    clearBearerAndSession();
  });

  it("redirects root to email sign-in when unauthenticated", async () => {
    renderWithRouter(<App />, ["/"]);
    await waitFor(() => {
      expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    });
  });

  it("renders design system gallery on /dev/ui", () => {
    renderWithRouter(<App />, [DEV_UI_BASE_PATH]);
    expect(screen.getByRole("heading", { name: /design system/i })).toBeInTheDocument();
  });

  describe("design system gallery host gating", () => {
    function stubHostname(hostname: string) {
      vi.stubGlobal("location", {
        hostname,
        host: hostname,
        protocol: "https:",
        origin: `https://${hostname}`,
        href: `https://${hostname}/`,
        pathname: "/",
        search: "",
        hash: "",
      });
    }

    /** Node can expose a localStorage global whose methods are missing (key-form page writes to it). */
    function installMemoryStorage() {
      const map = new Map<string, string>();
      const storage: Storage = {
        get length() {
          return map.size;
        },
        clear() {
          map.clear();
        },
        getItem(key: string) {
          return map.has(key) ? (map.get(key) ?? null) : null;
        },
        key(index: number) {
          return [...map.keys()][index] ?? null;
        },
        removeItem(key: string) {
          map.delete(key);
        },
        setItem(key: string, value: string) {
          map.set(key, value);
        },
      };
      vi.stubGlobal("localStorage", storage);
      Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
    }

    beforeEach(() => {
      installMemoryStorage();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    const galleryPaths = [DEV_UI_BASE_PATH, `${DEV_UI_BASE_PATH}/key-form`];

    describe.each(["d3v.okkey.io", "localhost", "127.0.0.1", "[::1]"])("on allowed host %s", (hostname) => {
      it.each(galleryPaths)("renders the gallery on %s for a guest", (path) => {
        vi.stubEnv("DEV", false);
        stubHostname(hostname);
        renderWithRouter(<App />, [path]);
        expect(screen.getByRole("heading", { name: /design system/i })).toBeInTheDocument();
      });
    });

    describe.each(["demo.okkey.io", "okkey.zzzoryn.ru", "vault.example.com"])(
      "on disallowed host %s",
      (hostname) => {
        it.each(galleryPaths)("redirects a guest from %s to email sign-in", async (path) => {
          vi.stubEnv("DEV", false);
          stubHostname(hostname);
          renderWithRouter(<App />, [path]);
          await waitFor(() => {
            expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
          });
          expect(screen.queryByRole("heading", { name: /design system/i })).not.toBeInTheDocument();
        });

        it.each(galleryPaths)("does not render the gallery on %s for a signed-in user", async (path) => {
          vi.stubEnv("DEV", false);
          stubHostname(hostname);
          seedBearerSession();
          renderWithRouter(<App />, [path]);
          await waitFor(() => {
            expect(screen.getByTestId("app-shell-title")).toHaveTextContent("Vault is locked");
          });
          expect(screen.queryByRole("heading", { name: /design system/i })).not.toBeInTheDocument();
          clearBearerAndSession();
        });
      },
    );
  });

  it("renders email sign-in on /auth/email", () => {
    renderWithRouter(<App />, [AUTH_EMAIL_PATH]);
    expect(screen.getByTestId("app-shell-title")).toHaveTextContent("Welcome to Okkey");
    expect(screen.queryByTestId("page-stub-notice")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^sign in$/i })).toBeInTheDocument();
  });

  it("redirects /auth/email to workspaces when bearer session exists", async () => {
    seedBearerSession();
    renderWithRouter(<App />, [AUTH_EMAIL_PATH]);
    await waitFor(() => {
      expect(screen.getByTestId("app-shell-title")).toHaveTextContent("Vault is locked");
    });
    clearBearerAndSession();
  });

  it("redirects /auth/otp to email when challenge is missing", async () => {
    renderWithRouter(<App />, [AUTH_OTP_PATH]);
    await waitFor(() => {
      expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    });
  });

  it("redirects /account/new when registration state is missing", async () => {
    renderWithRouter(<App />, [ACCOUNT_NEW_PATH]);
    await waitFor(() => {
      expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    });
  });

  it("redirects /workspaces to unlock when session exists but vault is locked", async () => {
    seedBearerSession();
    renderWithRouter(<App />, [DEFAULT_AUTHENTICATED_PATH]);
    await waitFor(() => {
      expect(screen.getByTestId("app-shell-title")).toHaveTextContent("Vault is locked");
    });
    clearBearerAndSession();
  });

  it("ignores legacy cleartext unlock sessionStorage and stays locked", async () => {
    seedBearerSession();
    const randomB64 = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    sessionStorage.setItem(
      VAULT_UNLOCK_TAB_KEY,
      JSON.stringify({
        v: 1,
        user_id: "1156820912149601",
        vault_key_b64: randomB64(),
        password_share_c_b64: randomB64(),
        last_activity_at: Date.now(),
      }),
    );
    renderWithRouter(<App />, [DEFAULT_AUTHENTICATED_PATH]);
    await waitFor(() => {
      expect(screen.getByTestId("app-shell-title")).toHaveTextContent("Vault is locked");
    });
    expect(sessionStorage.getItem(VAULT_UNLOCK_TAB_KEY)).toBeNull();
    expect(sessionStorage.getItem(VAULT_UNLOCK_TAB_KEY)?.includes("vault_key_b64") ?? false).toBe(
      false,
    );
    clearBearerAndSession();
  });

  it("renders vault unlock when authenticated", async () => {
    seedBearerSession();
    sessionStorage.setItem(
      PROFILE_STORAGE_KEY,
      JSON.stringify({
        email: "user@okkey.local",
        firstName: "Test",
        lastName: "User",
      }),
    );
    renderWithRouter(<App />, [ACCOUNT_LOCK_PATH]);
    await waitFor(() => {
      expect(screen.getByTestId("app-shell-title")).toHaveTextContent("Vault is locked");
    });
    expect(screen.getByText("user@okkey.local")).toBeInTheDocument();
    expect(screen.getByLabelText(/^master password$/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^unlock$/i })).toBeDisabled();
    clearBearerAndSession();
  });

  it("renders account restore with no-methods notice and link back to lock", async () => {
    seedBearerSession();
    sessionStorage.setItem(
      PROFILE_STORAGE_KEY,
      JSON.stringify({ email: "user@okkey.local", firstName: "Test", lastName: "User" }),
    );
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/account/recovery") && !url.includes("/key/")) {
        return new Response(
          JSON.stringify({
            entitlements: { recoveryKey: true, trustedDevices: false, trustedContacts: false },
            settings: { keyEnabled: false, devicesEnabled: false, contactsEnabled: false },
            key: { enrolled: false, createdAt: null, rotatedAt: null, exportedAt: null },
            contacts: [],
            confirmedContactCount: 0,
            minConfirmedContacts: 3,
            pendingInvites: [],
            servingAsContact: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "NOT_FOUND", message: "not found", requestId: "t" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithRouter(<App />, [ACCOUNT_RESTORE_PATH]);
    await waitFor(() => {
      expect(screen.getByTestId("app-shell-title")).toHaveTextContent("Forgot master password?");
    });
    await waitFor(() => {
      expect(screen.getByText(/^no recovery methods enabled$/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/paid|entitlement|тариф/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to master password/i })).toHaveAttribute("href", ACCOUNT_LOCK_PATH);
    vi.unstubAllGlobals();
    clearBearerAndSession();
  });

  it("renders account restore key method with input when key is enabled", async () => {
    seedBearerSession();
    sessionStorage.setItem(
      PROFILE_STORAGE_KEY,
      JSON.stringify({ email: "user@okkey.local", firstName: "Test", lastName: "User" }),
    );
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/account/recovery") && !url.includes("/key/")) {
        return new Response(
          JSON.stringify({
            entitlements: { recoveryKey: true, trustedDevices: false, trustedContacts: false },
            settings: { keyEnabled: true, devicesEnabled: false, contactsEnabled: false },
            key: {
              enrolled: true,
              createdAt: "2026-03-02T21:59:00.000Z",
              rotatedAt: null,
              exportedAt: null,
            },
            contacts: [],
            confirmedContactCount: 0,
            minConfirmedContacts: 3,
            pendingInvites: [],
            servingAsContact: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "NOT_FOUND", message: "not found", requestId: "t" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithRouter(<App />, [ACCOUNT_RESTORE_PATH]);
    await waitFor(() => {
      expect(screen.getByLabelText(/^choose a recovery method$/i)).toBeInTheDocument();
    });
    expect(screen.getByLabelText(/^choose a recovery method$/i)).toHaveTextContent(/recovery key/i);
    expect(screen.getByLabelText(/^recovery key$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^new master password$/i)).toBeInTheDocument();
    expect(screen.queryByText(/^no recovery methods enabled$/i)).not.toBeInTheDocument();
    vi.unstubAllGlobals();
    clearBearerAndSession();
  });

  it("shows error when unlocking without local vault bundle", async () => {
    seedBearerSession();
    sessionStorage.setItem(
      PROFILE_STORAGE_KEY,
      JSON.stringify({ email: "user@okkey.local" }),
    );
    // Unlock bootstraps A+B from the API when the local bundle is missing.
    // Fail account calls so bootstrap finishes empty and unlock surfaces no-bundle.
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: "NOT_FOUND", message: "not found", requestId: "t" }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithRouter(<App />, [ACCOUNT_LOCK_PATH]);
    await waitFor(() => {
      expect(screen.getByLabelText(/^master password$/i)).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText(/^master password$/i), { target: { value: "any" } });
    // Password alone is not enough while vaultUnlockBootstrapLoading is true.
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^unlock$/i })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: /^unlock$/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/no vault key data/i);
    vi.unstubAllGlobals();
    clearBearerAndSession();
  });

  function mockLocalStorage(values: Record<string, string | null>) {
    const storage = {
      getItem: (key: string) => (key in values ? values[key] : null),
      setItem: () => undefined,
      removeItem: () => undefined,
      clear: () => undefined,
      key: () => null,
      length: 0,
    };

    Object.defineProperty(window, "localStorage", {
      value: storage,
      configurable: true,
    });
  }

  function resetDocTheme() {
    document.documentElement.classList.remove("dark");
    document.documentElement.dataset.accent = "";
    delete document.documentElement.dataset.themePreference;
    delete document.documentElement.dataset.accentTint;
    document.documentElement.style.removeProperty("--background");
    document.documentElement.style.removeProperty("--card");
    document.documentElement.style.removeProperty("--popover");
    document.documentElement.style.removeProperty("--secondary");
    document.documentElement.style.removeProperty("--muted");
    document.documentElement.style.removeProperty("--muted-foreground");
    document.documentElement.style.removeProperty("--border");
    document.documentElement.style.removeProperty("--input");
    document.documentElement.style.removeProperty("--foreground");
    document.documentElement.style.removeProperty("--sidebar-background");
    document.documentElement.style.removeProperty("--sidebar-accent");
  }

  it("applies stored theme and accent", () => {
    mockLocalStorage({
      "okkey.theme": "dark",
      "okkey.accent": "a4",
    });
    resetDocTheme();

    applyStoredTheme();

    expect(document.documentElement.dataset.themePreference).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.accent).toBe("a4");
  });

  it("defaults to auto theme preference and resolves light when system prefers light", () => {
    mockLocalStorage({});
    resetDocTheme();

    applyStoredTheme();

    expect(document.documentElement.dataset.themePreference).toBe("auto");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.dataset.accent).toBe("a2");
  });

  it("auto theme resolves to dark when prefers-color-scheme is dark", () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-color-scheme: dark)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      onchange: null,
    }));
    mockLocalStorage({ "okkey.theme": "auto" });
    resetDocTheme();

    applyStoredTheme();

    expect(document.documentElement.dataset.themePreference).toBe("auto");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("falls back to accent a2 on invalid accentId", () => {
    mockLocalStorage({
      "okkey.theme": "dark",
      "okkey.accent": "invalid",
    });
    resetDocTheme();

    applyStoredTheme();

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.accent).toBe("a2");
  });

  it("accent tint off keeps semantic tokens from stylesheet only", () => {
    mockLocalStorage({
      "okkey.accent": "a5",
      "okkey.accentTint": "0",
    });
    resetDocTheme();

    applyStoredTheme();

    expect(document.documentElement.dataset.themePreference).toBe("auto");
    expect(document.documentElement.dataset.accentTint).toBe("off");
    expect(document.documentElement.style.getPropertyValue("--background")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--card")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--secondary")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--foreground")).toBe("");
  });

  it("accent tint defaults on and applies inline mixes when unset", () => {
    mockLocalStorage({
      "okkey.accent": "a5",
    });
    resetDocTheme();

    applyStoredTheme();

    expect(document.documentElement.dataset.themePreference).toBe("auto");
    expect(document.documentElement.dataset.accentTint).toBe("on");
    expect(document.documentElement.style.getPropertyValue("--background")).not.toBe("");
    expect(document.documentElement.style.getPropertyValue("--card")).not.toBe("");
    expect(document.documentElement.style.getPropertyValue("--secondary")).not.toBe("");
    expect(document.documentElement.style.getPropertyValue("--foreground")).not.toBe("");
  });
});
