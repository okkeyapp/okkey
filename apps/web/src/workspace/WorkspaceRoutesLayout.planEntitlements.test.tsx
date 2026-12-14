import { act, render, screen } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Workspace } from "@okkey/types";

import { ITEMS_PATH } from "../routes/paths";
import {
  resetBackendEnterpriseModulesActiveForTests,
  setBackendDeploymentMode,
  setBackendEnterpriseModulesActive,
} from "./planEntitlements";
import WorkspaceRoutesLayout from "./WorkspaceRoutesLayout";

const mocks = vi.hoisted(() => ({
  pathEnabled: false,
  listWorkspaces: vi.fn(),
  listWorkspaceVaults: vi.fn(),
  logout: vi.fn(),
  core: null as null | {
    listWorkspaces: ReturnType<typeof vi.fn>;
    listWorkspaceVaults: ReturnType<typeof vi.fn>;
    listWorkspacePersonalEvents: ReturnType<typeof vi.fn>;
    appendWorkspacePersonalEvent: ReturnType<typeof vi.fn>;
    listDevices: ReturnType<typeof vi.fn>;
  },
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

vi.mock("../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({
    userId: "user-1",
    profile: { email: "sasha@okkey.local", firstName: "Sasha", lastName: "Okkey" },
    logout: mocks.logout,
    passwordShareC: new Uint8Array(32),
    vaultKey: new Uint8Array(32),
    vaultUnlocked: true,
    currentDeviceId: "device-1",
    deviceTrustStatus: "trusted",
  }),
  useAuthenticatedCoreClient: () => mocks.core,
}));

vi.mock("../items/WorkspaceItemsContext", () => ({
  WorkspaceItemsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useWorkspaceItemsState: () => ({
    records: [],
    items: [],
    loading: false,
    bootstrapped: true,
    error: null,
    syncVersion: 0,
    getItemById: () => undefined,
    getItemActivityById: () => [],
    createItem: vi.fn(),
    updateItem: vi.fn(),
    updateItemQuiet: vi.fn(),
    setItemArchived: vi.fn(),
    setItemsArchived: vi.fn(),
    setItemDeleted: vi.fn(),
    setItemsDeleted: vi.fn(),
    refreshItems: vi.fn(),
    deletedItemsRetentionDays: 30,
    allowedFileExtensions: ["jpg", "png", "pdf", "zip", "rar"],
    maxFileSizeMb: 2,
    filesInItemsEnabled: true,
  }),
  useWorkspaceItems: () => ({
    records: [],
    items: [],
    loading: false,
    bootstrapped: true,
    error: null,
    syncVersion: 0,
    getItemById: () => undefined,
    getItemActivityById: () => [],
    createItem: vi.fn(),
    updateItem: vi.fn(),
    updateItemQuiet: vi.fn(),
    setItemArchived: vi.fn(),
    setItemsArchived: vi.fn(),
    setItemDeleted: vi.fn(),
    setItemsDeleted: vi.fn(),
    refreshItems: vi.fn(),
    deletedItemsRetentionDays: 30,
    allowedFileExtensions: ["jpg", "png", "pdf", "zip", "rar"],
    maxFileSizeMb: 2,
    filesInItemsEnabled: true,
  }),
}));

vi.mock("../folders/WorkspaceFoldersContext", () => ({
  WorkspaceFoldersProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useWorkspaceFolders: () => ({
    itemFolderByItemId: new Map(),
    itemFavoriteByItemId: new Set(),
    flatFolders: [],
    folderTree: [],
    createFolder: vi.fn(),
    assignItemToFolder: vi.fn(),
    setItemFavorite: vi.fn(),
    setItemsFavorite: vi.fn(),
  }),
  useWorkspaceFoldersState: () => ({
    folderTree: [],
    flatFolders: [],
    itemFolderByItemId: new Map(),
    itemFavoriteByItemId: new Set(),
    loading: false,
    bootstrapped: true,
    error: null,
    syncVersion: 0,
    createFolder: vi.fn(),
    commitFolderTree: vi.fn().mockResolvedValue(undefined),
    assignItemToFolder: vi.fn(),
    setItemFavorite: vi.fn(),
    setItemsFavorite: vi.fn(),
  }),
}));

vi.mock("../locale/LocaleContext", () => ({
  useLocale: () => ({
    locale: "en",
    t: (key: string) => key,
  }),
}));

vi.mock("../components/items/NewItemPopup", () => ({ default: () => null }));
vi.mock("../components/items/EditItemPopup", () => ({ default: () => null }));
vi.mock("../components/items/PersonalDataBootstrapController", () => ({ default: () => null }));
vi.mock("../product-tour/ProductTourController", () => ({ default: () => null }));
vi.mock("../product-tour/ProductTourContext", () => ({
  ProductTourProvider: ({ children }: { children: ReactNode }) => children,
  useProductTour: () => ({
    ready: true,
    completed: true,
    step: 1,
    setStep: async () => {},
    complete: async () => {},
    skip: async () => {},
  }),
}));
vi.mock("../components/folders/FoldersSettingsPopup", () => ({ default: () => null }));
vi.mock("../components/settings/SettingsPopup", () => ({
  default: ({
    children,
  }: {
    children: (args: { openSettingsPopup: () => void }) => ReactNode;
    t: unknown;
  }) => children({ openSettingsPopup: () => {} }),
}));

vi.mock("@okkey/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@okkey/ui")>();
  return {
    ...actual,
    DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
      <button type="button" onClick={onClick}>
        {children}
      </button>
    ),
    okkeyWorkspaceShellNavItems: () => [
      { id: "all", to: "/items", label: "All items" },
      { id: "cap", to: "/capsules", label: "Capsules" },
      { id: "tools", to: "/tools/generator", label: "Tools" },
      { id: "set", to: "/settings/general", label: "Settings" },
    ],
    Spinner: () => <span>Loading</span>,
    workspaceSwitcherActiveItemClassName: "active",
  };
});

vi.mock("../components/workspace/WorkspaceSidebarLayout", () => ({
  default: ({
    children,
    workspaceNavItems,
  }: {
    children: ReactNode;
    workspaceNavItems: Array<{ id: string; to?: string; label?: string }>;
  }) => (
    <div data-testid="workspace-layout">
      <nav data-testid="workspace-nav">
        {workspaceNavItems.map((item) => (
          <a key={item.id} data-testid={`nav-${item.id}`} href={item.to ?? "#"}>
            {item.label ?? item.id}
          </a>
        ))}
      </nav>
      <main>{children}</main>
    </div>
  ),
}));

const shellMount = vi.hoisted(() => ({ count: 0 }));

function ShellMountProbe({ children }: { children: ReactNode }) {
  useEffect(() => {
    shellMount.count += 1;
  }, []);
  return children;
}

async function flushReactEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("WorkspaceRoutesLayout plan entitlements", () => {
  const workspace: Workspace = {
    id: "workspace-1",
    name: "Personal",
    ownerId: "user-1",
    planTier: "FREE",
    planCustomOverride: false,
    planFeatureOverrides: {},
    deletedItemsRetentionDays: 30,
    allowedFileExtensions: ["jpg", "png", "pdf", "zip", "rar"],
    maxFileSizeMb: 2,
    filesInItemsEnabled: true,
    capsulePolicies: {
      allowMode: "all",
      allowMemberIds: [],
      allowedCapsuleTypes: ["text", "file", "item"] as const,
      forceMaxViews: 0,
      requireTimeDeactivation: false,
      requireAccess: false,
      accessAudience: "all_users",
      requirePassword: false,
      passwordAttemptLimit: 0,
      requireApproval: false,
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  beforeEach(() => {
    mocks.pathEnabled = false;
    shellMount.count = 0;
    mocks.listWorkspaces.mockReset();
    mocks.listWorkspaceVaults.mockReset();
    mocks.logout.mockReset();
    mocks.listWorkspaces.mockResolvedValue([workspace]);
    mocks.listWorkspaceVaults.mockResolvedValue([]);
    mocks.core = {
      listWorkspaces: mocks.listWorkspaces,
      listWorkspaceVaults: mocks.listWorkspaceVaults,
      listWorkspacePersonalEvents: vi.fn().mockResolvedValue({
        workspaceId: "workspace-1",
        userId: "user-1",
        afterVersion: 0,
        events: [],
        latestVersion: 0,
        hasMore: false,
      }),
      appendWorkspacePersonalEvent: vi.fn(),
      listDevices: vi.fn().mockResolvedValue({ devices: [], pending: [] }),
    };
    resetBackendEnterpriseModulesActiveForTests();
    setBackendDeploymentMode("self_hosted");
    setBackendEnterpriseModulesActive(false);
  });

  it("adds the monitoring nav item after entitlements notify without remounting the shell", async () => {
    render(
      <ShellMountProbe>
        <MemoryRouter initialEntries={[ITEMS_PATH]}>
          <Routes>
            <Route element={<WorkspaceRoutesLayout />}>
              <Route path={ITEMS_PATH} element={<div data-testid="items-outlet">items</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ShellMountProbe>,
    );

    await flushReactEffects();
    expect(screen.getByTestId("workspace-layout")).toBeInTheDocument();
    expect(screen.queryByTestId("nav-mon")).not.toBeInTheDocument();
    expect(shellMount.count).toBe(1);

    await act(async () => {
      mocks.pathEnabled = true;
      setBackendEnterpriseModulesActive(true);
    });

    await flushReactEffects();

    expect(screen.getByTestId("nav-mon")).toBeInTheDocument();
    expect(screen.getByTestId("nav-mon")).toHaveAttribute("href", "/monitoring");
    expect(shellMount.count).toBe(1);
    expect(screen.getByTestId("items-outlet")).toBeInTheDocument();
  });
});
