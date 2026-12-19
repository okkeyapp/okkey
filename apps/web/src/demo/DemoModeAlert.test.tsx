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
    expect(alert).toHaveClass("mt-4", "w-full");
    expect(alert.className).not.toMatch(/\bfixed\b/);
    expect(alert.querySelector('[role="alert"]')).toHaveClass("border-primary/30");
    expect(screen.getByText(formatWebMessage("en", "auth.demo.alertTitle"))).toBeInTheDocument();
    expect(screen.getByText(formatWebMessage("en", "auth.demo.alertBody"))).toBeInTheDocument();
    const body = formatWebMessage("en", "auth.demo.alertBody");
    expect(body).toMatch(/already filled in/i);
    expect(body).toMatch(/Sign in/);
    expect(body).toMatch(/public demo/i);
    expect(body).toMatch(/real passwords/i);
    expect(body).toContain(" - ");
    expect(body).not.toContain("—");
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
    expect(alert).toHaveClass("mt-4", "w-full");
    expect(alert.className).not.toMatch(/\bfixed\b/);
    expect(alert.querySelector('[role="alert"]')).toHaveClass("border-primary/30");
    expect(screen.getByText(formatWebMessage("ru", "auth.demo.alertTitle"))).toBeInTheDocument();
    expect(screen.getByText(formatWebMessage("ru", "auth.demo.alertBody"))).toBeInTheDocument();
    const body = formatWebMessage("ru", "auth.demo.alertBody");
    expect(body).toMatch(/предзаполнен/i);
    expect(body).toMatch(/публичн/i);
    expect(body).toMatch(/реальн/i);
    expect(body).toContain(" - ");
    expect(body).not.toContain("—");
  });

  it("renders nothing when demo mode is disabled", () => {
    setPublicDemoConfigForTests({ status: "disabled" });

    const { container } = render(<DemoModeAlert />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("auth-demo-alert")).not.toBeInTheDocument();
  });
});
