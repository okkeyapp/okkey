import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  resetBackendEnterpriseModulesActiveForTests,
  setBackendDeploymentMode,
  setBackendEnterpriseLicenseBuildPastUpdatesUntil,
  setBackendEnterpriseLicenseExpiresAt,
  setBackendEnterpriseLicenseLapsed,
} from "../workspace/planEntitlements";
import BuildPastUpdatesUntilBanner from "./BuildPastUpdatesUntilBanner";

const UPDATES_UNTIL = "2026-01-15T00:00:00.000Z";

function t(key: string, values?: Record<string, string | number | boolean>): string {
  if (values?.date) {
    return `${key}:${values.date}`;
  }
  return key;
}

function renderBanner(isAdmin = true) {
  return render(
    <MemoryRouter>
      <BuildPastUpdatesUntilBanner t={t} locale="en" isAdmin={isAdmin} />
    </MemoryRouter>,
  );
}

describe("BuildPastUpdatesUntilBanner", () => {
  beforeEach(() => {
    resetBackendEnterpriseModulesActiveForTests();
    setBackendDeploymentMode("self_hosted");
    setBackendEnterpriseLicenseLapsed(false);
    setBackendEnterpriseLicenseExpiresAt(UPDATES_UNTIL);
    setBackendEnterpriseLicenseBuildPastUpdatesUntil(false);
  });

  afterEach(() => {
    cleanup();
    resetBackendEnterpriseModulesActiveForTests();
  });

  it("shows with formatted updates-until date when the flag is set", () => {
    setBackendEnterpriseLicenseBuildPastUpdatesUntil(true);
    renderBanner();
    const banner = screen.getByTestId("build-past-updates-until-banner");
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent("web.plan.buildPastUpdatesUntilTitle");
    expect(banner).toHaveTextContent(/web\.plan\.buildPastUpdatesUntilBody:/);
    expect(banner).toHaveTextContent("web.plan.buildPastUpdatesUntilLink");
  });

  it("hides when the flag is false", () => {
    renderBanner();
    expect(screen.queryByTestId("build-past-updates-until-banner")).not.toBeInTheDocument();
  });

  it("hides for non-admins", () => {
    setBackendEnterpriseLicenseBuildPastUpdatesUntil(true);
    renderBanner(false);
    expect(screen.queryByTestId("build-past-updates-until-banner")).not.toBeInTheDocument();
  });

  it("hides on SaaS even when the flag is set", () => {
    setBackendDeploymentMode("saas");
    setBackendEnterpriseLicenseBuildPastUpdatesUntil(true);
    renderBanner();
    expect(screen.queryByTestId("build-past-updates-until-banner")).not.toBeInTheDocument();
  });

  it("hides when updates-until date is missing", () => {
    setBackendEnterpriseLicenseBuildPastUpdatesUntil(true);
    setBackendEnterpriseLicenseExpiresAt(null);
    renderBanner();
    expect(screen.queryByTestId("build-past-updates-until-banner")).not.toBeInTheDocument();
  });
});
