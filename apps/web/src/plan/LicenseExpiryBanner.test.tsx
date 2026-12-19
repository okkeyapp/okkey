import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  resetBackendEnterpriseModulesActiveForTests,
  setBackendDeploymentMode,
  setBackendEnterpriseLicenseBuildPastUpdatesUntil,
  setBackendEnterpriseLicenseExpiresAt,
  setBackendEnterpriseLicenseLapsed,
} from "../workspace/planEntitlements";
import LicenseExpiryBanner from "./LicenseExpiryBanner";

const NOW_MS = Date.parse("2026-06-15T12:00:00.000Z");

function expiresInDays(days: number): string {
  const base = Date.UTC(2026, 5, 15);
  return new Date(base + days * 24 * 60 * 60 * 1000).toISOString();
}

function t(key: string, values?: Record<string, string | number | boolean>): string {
  if (values?.date) {
    return `${key}:${values.date}`;
  }
  return key;
}

describe("LicenseExpiryBanner thresholds", () => {
  beforeEach(() => {
    resetBackendEnterpriseModulesActiveForTests();
    setBackendDeploymentMode("self_hosted");
    setBackendEnterpriseLicenseLapsed(false);
  });

  afterEach(() => {
    cleanup();
    resetBackendEnterpriseModulesActiveForTests();
  });

  it.each([
    { days: 31, expected: null },
    { days: 30, expected: "30" },
    { days: 8, expected: "30" },
    { days: 7, expected: "7" },
    { days: 2, expected: "7" },
    { days: 1, expected: "1" },
    { days: 0, expected: null },
  ] as const)("days=$days → threshold $expected", ({ days, expected }) => {
    setBackendEnterpriseLicenseExpiresAt(expiresInDays(days));
    render(<LicenseExpiryBanner t={t} locale="en" isAdmin nowMs={NOW_MS} />);
    if (expected == null) {
      expect(screen.queryByTestId("license-expiry-banner")).not.toBeInTheDocument();
    } else {
      expect(screen.getByTestId("license-expiry-banner")).toHaveAttribute(
        "data-threshold",
        expected,
      );
    }
  });

  it("hides for non-admins even inside the 30-day window", () => {
    setBackendEnterpriseLicenseExpiresAt(expiresInDays(30));
    render(<LicenseExpiryBanner t={t} locale="en" isAdmin={false} nowMs={NOW_MS} />);
    expect(screen.queryByTestId("license-expiry-banner")).not.toBeInTheDocument();
  });

  it("hides after lapse (existing lapsed note covers that state)", () => {
    setBackendEnterpriseLicenseExpiresAt(expiresInDays(7));
    setBackendEnterpriseLicenseLapsed(true);
    render(<LicenseExpiryBanner t={t} locale="en" isAdmin nowMs={NOW_MS} />);
    expect(screen.queryByTestId("license-expiry-banner")).not.toBeInTheDocument();
  });

  it("shows on SaaS when an end date is published", () => {
    setBackendDeploymentMode("saas");
    setBackendEnterpriseLicenseExpiresAt(expiresInDays(7));
    setBackendEnterpriseLicenseLapsed(false);
    render(<LicenseExpiryBanner t={t} locale="en" isAdmin nowMs={NOW_MS} />);
    expect(screen.getByTestId("license-expiry-banner")).toHaveAttribute("data-threshold", "7");
    expect(screen.getByTestId("license-expiry-banner")).toHaveTextContent(
      "web.plan.saasLicenseExpiryBannerTitle",
    );
  });

  it("hides when the running build is past updates-until", () => {
    setBackendEnterpriseLicenseExpiresAt(expiresInDays(7));
    setBackendEnterpriseLicenseBuildPastUpdatesUntil(true);
    render(<LicenseExpiryBanner t={t} locale="en" isAdmin nowMs={NOW_MS} />);
    expect(screen.queryByTestId("license-expiry-banner")).not.toBeInTheDocument();
  });

  it("renders pre-expiry copy keys for the 30 / 7 / 1 windows", () => {
    setBackendEnterpriseLicenseExpiresAt(expiresInDays(30));
    render(<LicenseExpiryBanner t={t} locale="en" isAdmin nowMs={NOW_MS} />);
    expect(screen.getByTestId("license-expiry-banner")).toHaveTextContent(
      "web.plan.licenseExpiryBannerTitle",
    );
    expect(screen.getByTestId("license-expiry-banner")).toHaveTextContent(
      /web\.plan\.licenseExpiryBanner30:/,
    );
  });
});
