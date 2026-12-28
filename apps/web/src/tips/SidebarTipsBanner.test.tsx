import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMocks = vi.hoisted(() => ({
  getTwoFactorStatus: vi.fn(),
}));

const coreMock = vi.hoisted(() => ({
  getHttpClient: () => ({}),
  getServerMailSettings: vi.fn(),
}));

vi.mock("@okkey/auth", () => ({
  AuthClient: class {
    getTwoFactorStatus = authMocks.getTwoFactorStatus;
  },
}));

vi.mock("@okkey/ui", () => ({
  cn: (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" "),
  useSidebar: () => ({ expanded: true }),
  useOkkeyAppShellLayout: () => ({ isMobile: false }),
}));

vi.mock("../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({ userId: "user-1" }),
  useAuthenticatedCoreClient: () => coreMock,
}));

vi.mock("../locale/LocaleContext", () => ({
  useLocale: () => ({ locale: "en", t: (key: string) => key }),
}));

vi.mock("../workspace/planEntitlements", () => ({
  webDeploymentMode: () => "saas",
}));

import { dispatchTwoFactorStatusChanged } from "../auth/twoFactorStatusEvents";
import SidebarTipsBanner from "./SidebarTipsBanner";

const TWO_FACTOR_TITLE = "web.tips.enableTwoFactor.title";

function status(enabled: boolean) {
  return {
    enabled,
    backupCodesRemaining: 0,
    backupCodesGeneratedAt: null,
    backupCodesExportedAt: null,
  };
}

/** Walks the slider until the two-factor tip is active (other tips may be shown first). */
function twoFactorTipVisible(): boolean {
  const banner = screen.queryByTestId("sidebar-tips-banner");
  if (!banner) {
    return false;
  }
  const count = Number(banner.getAttribute("data-tip-count"));
  for (let i = 0; i < count; i += 1) {
    if (screen.queryByTestId("sidebar-tips-banner")?.getAttribute("data-tip-id") === "enableTwoFactor") {
      return true;
    }
    const next = screen.queryByTestId("sidebar-tips-next");
    if (!next) {
      break;
    }
    fireEvent.click(next);
  }
  return false;
}

function renderBanner() {
  return render(
    <MemoryRouter>
      <SidebarTipsBanner workspaceId="ws-1" isWorkspaceOwner={false} />
    </MemoryRouter>,
  );
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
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
}

const originalLocalStorage = Object.getOwnPropertyDescriptor(window, "localStorage");

describe("SidebarTipsBanner two-factor tip synchronization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Fresh in-memory Storage per test: the environment's localStorage may lack clear().
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
    authMocks.getTwoFactorStatus.mockResolvedValue(status(false));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalLocalStorage) {
      Object.defineProperty(window, "localStorage", originalLocalStorage);
    }
  });

  it("shows the tip when 2FA is disabled, hides it on enable and shows it again on disable", async () => {
    renderBanner();
    await waitFor(() => expect(twoFactorTipVisible()).toBe(true));
    expect(screen.getByText(TWO_FACTOR_TITLE)).toBeTruthy();

    act(() => dispatchTwoFactorStatusChanged(true));
    await waitFor(() => expect(twoFactorTipVisible()).toBe(false));

    act(() => dispatchTwoFactorStatusChanged(false));
    await waitFor(() => expect(twoFactorTipVisible()).toBe(true));
    expect(authMocks.getTwoFactorStatus).toHaveBeenCalledTimes(1);
  });

  it("does not show the tip after disable when the banner was dismissed", async () => {
    renderBanner();
    await waitFor(() => expect(twoFactorTipVisible()).toBe(true));

    fireEvent.click(screen.getByTestId("sidebar-tips-dismiss"));
    expect(screen.queryByTestId("sidebar-tips-banner")).toBeNull();

    act(() => dispatchTwoFactorStatusChanged(true));
    act(() => dispatchTwoFactorStatusChanged(false));
    expect(screen.queryByTestId("sidebar-tips-banner")).toBeNull();
  });

  it("refetches status when the window gains focus", async () => {
    renderBanner();
    await waitFor(() => expect(twoFactorTipVisible()).toBe(true));

    authMocks.getTwoFactorStatus.mockResolvedValue(status(true));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(twoFactorTipVisible()).toBe(false));
    expect(authMocks.getTwoFactorStatus).toHaveBeenCalledTimes(2);
  });

  it("refetches status when the tab becomes visible and ignores hidden state", async () => {
    renderBanner();
    await waitFor(() => expect(twoFactorTipVisible()).toBe(true));

    authMocks.getTwoFactorStatus.mockResolvedValue(status(true));
    const visibility = vi.spyOn(document, "visibilityState", "get");

    visibility.mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(authMocks.getTwoFactorStatus).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(twoFactorTipVisible()).toBe(false));
    expect(authMocks.getTwoFactorStatus).toHaveBeenCalledTimes(2);
  });
});
