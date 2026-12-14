import { act, render, screen } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter, Outlet } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetBackendEnterpriseModulesActiveForTests,
  setBackendDeploymentMode,
  setBackendEnterpriseModulesActive,
} from "../workspace/planEntitlements";

const mocks = vi.hoisted(() => ({
  pathEnabled: false,
  appMountCount: 0,
}));

vi.mock("@okkey-enterprise/monitoring", () => ({
  default: {
    MonitoringPage: null,
    get monitoringPath() {
      return mocks.pathEnabled ? "/monitoring" : null;
    },
    useMonitoringIssueItemIds: () => undefined,
  },
}));

vi.mock("@okkey-enterprise/workspace-tenancy", () => ({
  default: { canCreateWorkspace: true, DangerZoneSection: null },
}));

vi.mock("@okkey-enterprise/legal", () => ({
  default: { PrivacyPolicyPage: () => <div data-testid="privacy-policy" /> },
}));

vi.mock("../auth/ProtectedVaultLayout", () => ({
  default: () => <Outlet />,
}));

vi.mock("../workspace/WorkspaceRoutesLayout", () => ({
  default: () => <Outlet />,
}));

vi.mock("../pages/workspace/WorkspaceSectionPage", () => ({
  default: () => <div data-testid="workspace-section">section</div>,
}));

vi.mock("../pages/workspace/WorkspaceNotFoundPage", () => ({
  default: () => <div data-testid="workspace-not-found">not-found</div>,
}));

vi.mock("../pages/workspace/SettingsIndexRedirect", () => ({
  default: () => null,
}));
vi.mock("../pages/workspace/PersonalDevicesSettingsRedirect", () => ({
  default: () => null,
}));
vi.mock("../pages/workspace/ToolsIndexRedirect", () => ({
  default: () => null,
}));
vi.mock("../pages/workspace/LegacyWorkspaceNestedRedirect", () => ({
  default: () => null,
}));
vi.mock("../pages/workspaces/WorkspacesPage", () => ({
  default: () => <div data-testid="workspaces-page" />,
}));

import AppRoutes from "./AppRoutes";

function AppMountProbe({ children }: { children: ReactNode }) {
  useEffect(() => {
    mocks.appMountCount += 1;
  }, []);
  return children;
}

describe("AppRoutes plan entitlements", () => {
  beforeEach(() => {
    mocks.pathEnabled = false;
    mocks.appMountCount = 0;
    resetBackendEnterpriseModulesActiveForTests();
    setBackendDeploymentMode("self_hosted");
    setBackendEnterpriseModulesActive(false);
  });

  it("mounts a module route after entitlements notify without remounting the app", async () => {
    render(
      <AppMountProbe>
        <MemoryRouter initialEntries={["/monitoring"]}>
          <AppRoutes />
        </MemoryRouter>
      </AppMountProbe>,
    );

    expect(screen.getByTestId("workspace-not-found")).toBeInTheDocument();
    expect(screen.queryByTestId("workspace-section")).not.toBeInTheDocument();
    expect(mocks.appMountCount).toBe(1);

    await act(async () => {
      mocks.pathEnabled = true;
      setBackendEnterpriseModulesActive(true);
    });

    expect(screen.getByTestId("workspace-section")).toBeInTheDocument();
    expect(screen.queryByTestId("workspace-not-found")).not.toBeInTheDocument();
    expect(mocks.appMountCount).toBe(1);
  });
});
