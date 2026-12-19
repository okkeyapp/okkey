import { formatWebMessage } from "@okkey/i18n";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetPublicDemoConfigCache,
  setPublicDemoConfigForTests,
} from "./publicDemoConfig";

const localeState = vi.hoisted(() => ({ locale: "en" as "en" | "ru" }));

vi.mock("../locale/LocaleContext", () => ({
  useLocale: () => ({
    get locale() {
      return localeState.locale;
    },
    setLocale: () => {},
    t: (key: string) => formatWebMessage(localeState.locale, key),
  }),
}));

import DemoModeAlert from "./DemoModeAlert";

describe("DemoModeAlert", () => {
  beforeEach(() => {
    resetPublicDemoConfigCache();
    localeState.locale = "en";
  });

  it("renders the English demo info alert when demo mode is enabled", () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-pass" },
    });
    localeState.locale = "en";

    render(<DemoModeAlert />);

    const alert = screen.getByTestId("auth-demo-alert");
    expect(alert).toBeInTheDocument();
    expect(alert.querySelector('[role="alert"]')).toHaveClass("border-primary/30");
    expect(screen.getByText(formatWebMessage("en", "auth.demo.alertTitle"))).toBeInTheDocument();
    expect(screen.getByText(formatWebMessage("en", "auth.demo.alertBody"))).toBeInTheDocument();
    expect(formatWebMessage("en", "auth.demo.alertBody")).toMatch(/public demo/i);
    expect(formatWebMessage("en", "auth.demo.alertBody")).toMatch(/real passwords/i);
  });

  it("renders the Russian demo info alert when demo mode is enabled", () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-pass" },
    });
    localeState.locale = "ru";

    render(<DemoModeAlert />);

    const alert = screen.getByTestId("auth-demo-alert");
    expect(alert).toBeInTheDocument();
    expect(alert.querySelector('[role="alert"]')).toHaveClass("border-primary/30");
    expect(screen.getByText(formatWebMessage("ru", "auth.demo.alertTitle"))).toBeInTheDocument();
    expect(screen.getByText(formatWebMessage("ru", "auth.demo.alertBody"))).toBeInTheDocument();
    expect(formatWebMessage("ru", "auth.demo.alertBody")).toMatch(/публичн/i);
    expect(formatWebMessage("ru", "auth.demo.alertBody")).toMatch(/реальн/i);
  });

  it("renders nothing when demo mode is disabled", () => {
    setPublicDemoConfigForTests({ status: "disabled" });

    const { container } = render(<DemoModeAlert />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("auth-demo-alert")).not.toBeInTheDocument();
  });
});
