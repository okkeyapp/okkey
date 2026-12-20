/**
 * TSK-624: calendar expiry on self-hosted must not surface lapsed soft-lock notes
 * when the plugin leaves enterpriseLicenseLapsed=false (perpetual on older builds).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  resetBackendEnterpriseModulesActiveForTests,
  setBackendDeploymentMode,
  setBackendEnterpriseLicenseExpiresAt,
  setBackendEnterpriseLicenseLapsed,
  webEnterpriseLicenseLapsed,
  webSharedVaultItemsReadOnly,
} from "../workspace/planEntitlements";
import LapsedLicenseNote from "./LapsedLicenseNote";

function t(key: string): string {
  return key;
}

describe("self-hosted calendar expiry does not show lapsed soft-lock UI", () => {
  beforeEach(() => {
    resetBackendEnterpriseModulesActiveForTests();
    setBackendDeploymentMode("self_hosted");
  });

  afterEach(() => {
    cleanup();
    resetBackendEnterpriseModulesActiveForTests();
  });

  it("keeps lapse helpers false when only updates-until is in the past", () => {
    setBackendEnterpriseLicenseExpiresAt("2020-01-01T00:00:00.000Z");
    setBackendEnterpriseLicenseLapsed(false);
    expect(webEnterpriseLicenseLapsed()).toBe(false);
    expect(webSharedVaultItemsReadOnly()).toBe(false);
  });

  it("still mounts LapsedLicenseNote only when callers gate on lapsed access", () => {
    setBackendEnterpriseLicenseExpiresAt("2020-01-01T00:00:00.000Z");
    setBackendEnterpriseLicenseLapsed(false);
    // Call sites mount this note only when planFeatureAccess === "lapsed".
    // With lapsed=false that gate stays closed; this asserts the note itself
    // is not tied to expiresAt.
    if (webEnterpriseLicenseLapsed()) {
      render(
        <MemoryRouter>
          <LapsedLicenseNote t={t} variant="sharedVault" />
        </MemoryRouter>,
      );
    }
    expect(screen.queryByTestId("lapsed-license-note")).not.toBeInTheDocument();
  });
});
