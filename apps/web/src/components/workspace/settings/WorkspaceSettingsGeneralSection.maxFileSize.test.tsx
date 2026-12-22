import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import {
  resetPublicDemoConfigCache,
  setPublicDemoConfigForTests,
} from "../../../demo/publicDemoConfig";

const coreMock = vi.hoisted(() => ({
  getWorkspaceSettings: vi.fn(),
  updateWorkspaceSettings: vi.fn(),
  listWorkspaceMembers: vi.fn(),
  listWorkspaceMemberDirectory: vi.fn(),
}));

vi.mock("../../../auth/AuthVaultContext", () => ({
  useAuthenticatedCoreClient: () => coreMock,
  useAuthVault: () => ({
    userId: "user-1",
    accessToken: "token",
    vaultKey: new Uint8Array([1, 2, 3]),
  }),
}));

vi.mock("../../../workspace/useWebPlanEntitlementsRevision", () => ({
  useWebPlanEntitlementsRevision: () => 0,
}));

vi.mock("../../../hooks/useWorkspaceLogoUrl", () => ({
  useWorkspaceLogoUrl: () => null,
}));

vi.mock("./ServerMailSettingsBlock", () => ({
  default: () => null,
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    promise: vi.fn((action: () => Promise<unknown>) => ({
      unwrap: () => Promise.resolve(action()),
    })),
  },
}));

import WorkspaceSettingsGeneralSection from "./WorkspaceSettingsGeneralSection";

const t = (key: string) => key;

const workspace = {
  id: "1000000000000000100",
  name: "Demo workspace",
  ownerId: "user-1",
  logoKeyVersion: null,
  clientSettingsCiphertext: null,
} as const;

describe("WorkspaceSettingsGeneralSection max file size demo mode", () => {
  beforeEach(() => {
    resetPublicDemoConfigCache();
    coreMock.getWorkspaceSettings.mockReset();
    coreMock.updateWorkspaceSettings.mockReset();
    coreMock.listWorkspaceMembers.mockReset();
    coreMock.listWorkspaceMemberDirectory.mockReset();
    coreMock.listWorkspaceMemberDirectory.mockResolvedValue({ members: [] });
    coreMock.getWorkspaceSettings.mockResolvedValue({
      name: workspace.name,
      tile_color: "#112233",
      logo_vault_id: null,
      logo_attachment_id: null,
      logo_key_version: null,
      client_settings_ciphertext: null,
      deleted_items_retention_days: 30,
      allowed_file_extensions: ["pdf"],
      max_file_size_mb: 25,
      files_in_items_enabled: true,
      capsule_policies: null,
    });
    coreMock.updateWorkspaceSettings.mockImplementation(async (_id, patch) => ({
      name: workspace.name,
      tile_color: "#112233",
      logo_vault_id: null,
      logo_attachment_id: null,
      logo_key_version: null,
      client_settings_ciphertext: null,
      deleted_items_retention_days: 30,
      allowed_file_extensions: ["pdf"],
      max_file_size_mb: 25,
      files_in_items_enabled: true,
      capsule_policies: null,
      ...patch,
    }));
    coreMock.listWorkspaceMembers.mockResolvedValue({ members: [] });
  });

  it("keeps max file size editable when demo mode is disabled", async () => {
    setPublicDemoConfigForTests({ status: "disabled" });
    render(
      <MemoryRouter>
        <WorkspaceSettingsGeneralSection
          workspaceId={workspace.id}
          workspace={workspace as never}
          vaults={[]}
          t={t}
          panel="items"
          canPut
        />
      </MemoryRouter>,
    );

    const input = await screen.findByTestId("workspace-max-file-size-mb");
    expect(input).not.toBeDisabled();
    fireEvent.change(input, { target: { value: "40" } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(coreMock.updateWorkspaceSettings).toHaveBeenCalledWith(
        workspace.id,
        expect.objectContaining({ max_file_size_mb: 40 }),
      );
    });
  });

  it("disables max file size when public demo mode is enabled", async () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-pass" },
    });
    render(
      <MemoryRouter>
        <WorkspaceSettingsGeneralSection
          workspaceId={workspace.id}
          workspace={workspace as never}
          vaults={[]}
          t={t}
          panel="items"
          canPut
        />
      </MemoryRouter>,
    );

    const input = await screen.findByTestId("workspace-max-file-size-mb");
    expect(input).toBeDisabled();
    expect(screen.getByTestId("workspace-max-file-size-demo-hint")).toHaveTextContent(
      "web.demo.actionUnavailable",
    );
    fireEvent.change(input, { target: { value: "40" } });
    fireEvent.blur(input);
    expect(coreMock.updateWorkspaceSettings).not.toHaveBeenCalled();
  });
});
