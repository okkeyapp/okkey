import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetPublicDemoConfigCache,
  setPublicDemoConfigForTests,
} from "../../demo/publicDemoConfig";

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthenticatedCoreClient: () => ({
    getAccountProfile: vi.fn(async () => ({
      first_name: "Demo",
      last_name: "User",
      billing_region: "US",
      locale: "en",
    })),
    updateAccountProfile: vi.fn(),
  }),
  useAuthVault: () => ({
    profile: { firstName: "Demo", lastName: "User", email: "demo@example.com" },
    updateLocalProfile: vi.fn(),
  }),
}));

vi.mock("../../locale/LocaleContext", () => ({
  useLocale: () => ({
    locale: "en",
    setLocale: vi.fn(),
    t: (key: string) => key,
  }),
}));

vi.mock("./AccountSecurityScoreBlock", () => ({
  default: () => null,
}));

vi.mock("./useSettingsPopupCache", () => ({
  useSettingsPopupCacheEntry: () => ({
    data: {
      first_name: "Demo",
      last_name: "User",
      billing_region: "US",
      locale: "en",
    },
    setData: vi.fn(),
  }),
}));

import SettingsGeneralContent from "./SettingsGeneralContent";

const t = (key: string) => key;

describe("SettingsGeneralContent demo mode", () => {
  beforeEach(() => {
    resetPublicDemoConfigCache();
  });

  it("keeps change-email enabled when demo mode is disabled", () => {
    setPublicDemoConfigForTests({ status: "disabled" });
    render(<SettingsGeneralContent t={t} />);

    const button = screen.getByTestId("settings-change-email");
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    expect(screen.getAllByText("web.settingsPopup.emailChange.title").length).toBeGreaterThan(0);
  });

  it("disables change-email when public demo mode is enabled", () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-pass" },
    });
    render(<SettingsGeneralContent t={t} />);

    const button = screen.getByTestId("settings-change-email");
    expect(button).toBeDisabled();
    expect(screen.getByTestId("demo-disabled-control")).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.queryAllByText("web.settingsPopup.emailChange.title")).toHaveLength(0);
  });
});
