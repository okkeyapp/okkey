import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetPublicDemoConfigCache,
  setPublicDemoConfigForTests,
} from "../../demo/publicDemoConfig";

const coreMocks = vi.hoisted(() => ({
  listDevices: vi.fn(),
  approveDevice: vi.fn(),
  revokeDevice: vi.fn(),
  rejectDevice: vi.fn(),
  patchDevice: vi.fn(),
  blockDevice: vi.fn(),
  unblockDevice: vi.fn(),
}));

const authState = vi.hoisted(() => ({ userId: undefined as string | undefined }));

const shareMocks = vi.hoisted(() => ({
  sealLocalShareForPendingDevice: vi.fn(async () => null as Uint8Array | null),
  readVaultBundle: vi.fn(() => null as { device_share_b64: string } | null),
  replacementDeviceShareForApproval: vi.fn(async () => "wrapped-share"),
}));

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthenticatedCoreClient: () => coreMocks,
  useAuthVault: () => ({
    hasVaultBundle: true,
    currentDeviceId: "d-current",
    userId: authState.userId,
  }),
}));

vi.mock("../../auth/deviceShareDelivery", () => ({
  sealLocalShareForPendingDevice: (...args: unknown[]) =>
    shareMocks.sealLocalShareForPendingDevice(...args),
}));

vi.mock("../../auth/localVaultBundle", () => ({
  readVaultBundle: (...args: unknown[]) => shareMocks.readVaultBundle(...args),
}));

vi.mock("../../auth/approveDeviceShare", () => ({
  replacementDeviceShareForApproval: (...args: unknown[]) =>
    shareMocks.replacementDeviceShareForApproval(...args),
}));

vi.mock("../../auth/deviceFingerprint", () => ({
  getOrCreateDeviceFingerprint: () => "a".repeat(64),
}));

vi.mock("../../locale/LocaleContext", () => ({
  useLocale: () => ({ locale: "ru", t: (key: string) => key }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("./DeviceTypeIcon", () => ({
  DeviceTypeIcon: () => <div data-testid="device-icon" />,
  resolveDeviceFormIcon: () => "laptop",
  resolveDeviceBrandIcon: () => "windows",
}));

import { toast } from "sonner";

import SettingsDevicesContent, { parseOsFromDeviceName } from "./SettingsDevicesContent";
import { clearSettingsPopupCache } from "./settingsPopupCache";

const t = (key: string, values?: Record<string, string | number>) => {
  if (!values) {
    return key;
  }
  return Object.entries(values).reduce(
    (message, [name, value]) => message.replace(`{${name}}`, String(value)),
    key,
  );
};

function trustedDevice(overrides?: Record<string, unknown>) {
  return {
    device_id: "d-current",
    device_name: "Web Chrome",
    device_fingerprint: "web_app-chrome-macos-14",
    status: "trusted",
    platform: "desktop",
    os_name: "macOS",
    os_version: "14",
    app_version: "1.0.0",
    client_type: "web",
    ip_address: "10.0.0.1",
    country: "Singapore",
    city: "Singapore",
    created_at: "2026-01-01T00:00:00.000Z",
    last_seen_at: new Date().toISOString(),
    approved_at: "2026-01-01T00:00:00.000Z",
    is_current: true,
    approval_expires_at: null,
    ...overrides,
  };
}

function pendingDevice(overrides?: Record<string, unknown>) {
  return {
    device_id: "d-pending",
    device_name: "Desktop Windows 11",
    device_fingerprint: "b".repeat(64),
    status: "pending_approval",
    platform: "desktop",
    os_name: "Windows 11",
    os_version: "11",
    app_version: "1.0.0",
    client_type: "desktop",
    ip_address: "82.123.321.44",
    country: "Singapore",
    city: "Singapore",
    created_at: new Date().toISOString(),
    last_seen_at: null,
    approved_at: null,
    is_current: false,
    approval_expires_at: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };
}

describe("parseOsFromDeviceName", () => {
  it("extracts OS from UA-style device names", () => {
    expect(
      parseOsFromDeviceName(
        "Web · Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      ),
    ).toBe("macOS");
    expect(parseOsFromDeviceName("Web · Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
      "Windows",
    );
    expect(parseOsFromDeviceName("Friendly laptop")).toBeNull();
  });
});

describe("SettingsDevicesContent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPublicDemoConfigCache();
    setPublicDemoConfigForTests({ status: "disabled" });
    authState.userId = undefined;
    shareMocks.sealLocalShareForPendingDevice.mockResolvedValue(null);
    shareMocks.readVaultBundle.mockReturnValue(null);
    shareMocks.replacementDeviceShareForApproval.mockResolvedValue("wrapped-share");
    clearSettingsPopupCache();
    coreMocks.listDevices.mockResolvedValue({
      devices: [trustedDevice()],
      pending: [pendingDevice()],
      blocked: [],
    });
    coreMocks.approveDevice.mockResolvedValue({ device_id: "d-pending", status: "trusted" });
    coreMocks.revokeDevice.mockResolvedValue({ device_id: "d-pending", status: "revoked" });
    coreMocks.rejectDevice.mockResolvedValue({ device_id: "d-pending", status: "revoked" });
    coreMocks.blockDevice.mockResolvedValue({
      device_id: "d-pending",
      status: "blocked",
      blocked_until: null,
    });
    coreMocks.unblockDevice.mockResolvedValue({ device_id: "d-pending", status: "revoked" });
    coreMocks.patchDevice.mockResolvedValue({
      device_id: "d-other",
      device_name: "Renamed",
    });
  });

  it("renders pending banner and trusted list", async () => {
    render(<SettingsDevicesContent t={t} />);

    expect(await screen.findByText("Desktop Windows 11")).toBeTruthy();
    expect(screen.getByText("Web Chrome")).toBeTruthy();
    expect(screen.getByText("web.settingsPopup.devices.pending.trust")).toBeTruthy();
    expect(screen.getByText("web.settingsPopup.devices.list.currentBadge")).toBeTruthy();
  });

  it("shows OS inferred from device_name when os_name is unknown", async () => {
    coreMocks.listDevices.mockResolvedValue({
      devices: [
        trustedDevice({
          device_name:
            "Web · Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          os_name: "unknown",
          platform: "unknown",
        }),
      ],
      pending: [],
      blocked: [],
    });

    render(<SettingsDevicesContent t={t} />);

    expect(
      await screen.findByText(
        (_, node) => (node?.textContent ?? "").replace(/\u00A0/g, " ") === "Web · Chrome · macOS",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Web Chrome")).toBeTruthy();
  });

  it("marks device current via fingerprint when API is_current is false", async () => {
    coreMocks.listDevices.mockResolvedValue({
      devices: [
        trustedDevice({
          is_current: false,
          device_fingerprint: "a".repeat(64),
        }),
        trustedDevice({
          device_id: "d-other",
          device_name: "Other laptop",
          device_fingerprint: "b".repeat(64),
          is_current: false,
        }),
      ],
      pending: [],
      blocked: [],
    });

    render(<SettingsDevicesContent t={t} />);

    expect(await screen.findByText("Web Chrome")).toBeTruthy();
    expect(screen.getByText("web.settingsPopup.devices.list.currentBadge")).toBeTruthy();
    // Current + other device both expose the actions menu (current: rename only).
    expect(screen.getAllByLabelText("web.settingsPopup.devices.actions.menu")).toHaveLength(2);
  });

  it("does not mark sole trusted device current when fingerprints differ", async () => {
    coreMocks.listDevices.mockResolvedValue({
      devices: [
        trustedDevice({
          device_id: "d-other",
          is_current: false,
          device_fingerprint: "f".repeat(64),
        }),
      ],
      pending: [],
      blocked: [],
    });

    render(<SettingsDevicesContent t={t} />);

    expect(await screen.findByText("Web Chrome")).toBeTruthy();
    expect(screen.queryByText("web.settingsPopup.devices.list.currentBadge")).toBeNull();
    expect(screen.getByLabelText("web.settingsPopup.devices.actions.menu")).toBeTruthy();
  });

  it("shows actions menu for current and other devices", async () => {
    coreMocks.listDevices.mockResolvedValue({
      devices: [
        trustedDevice(),
        trustedDevice({
          device_id: "d-other",
          device_name: "Other laptop",
          device_fingerprint: "b".repeat(64),
          is_current: false,
        }),
      ],
      pending: [],
      blocked: [],
    });

    render(<SettingsDevicesContent t={t} />);

    expect(await screen.findByText("Web Chrome")).toBeTruthy();
    expect(screen.getByText("web.settingsPopup.devices.list.currentBadge")).toBeTruthy();
    expect(screen.getAllByLabelText("web.settingsPopup.devices.actions.menu")).toHaveLength(2);
  });

  it("does not approve a pending device that has no share wrap keys", async () => {
    render(<SettingsDevicesContent t={t} />);
    await screen.findByText("Desktop Windows 11");

    fireEvent.click(screen.getByText("web.settingsPopup.devices.pending.trust"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
    });
    expect(coreMocks.approveDevice).not.toHaveBeenCalled();
  });

  it("trusts a pending device with a wrapped share", async () => {
    authState.userId = "user-1";
    shareMocks.readVaultBundle.mockReturnValue({ device_share_b64: "bG9jYWw=" });
    let approved = false;
    coreMocks.approveDevice.mockImplementation(async () => {
      approved = true;
      return { device_id: "d-pending", status: "trusted" };
    });
    coreMocks.listDevices.mockImplementation(async () => {
      if (!approved) {
        return {
          devices: [trustedDevice()],
          pending: [
            pendingDevice({
              share_wrap_ed25519_public_key: "ZWQ=",
              share_wrap_pq_public_key: "cHE=",
            }),
          ],
          blocked: [],
        };
      }
      return {
        devices: [
          trustedDevice({
            device_id: "d-pending",
            device_name: "Approved extension",
            device_fingerprint: "b".repeat(64),
            is_current: false,
          }),
          trustedDevice(),
        ],
        pending: [],
        blocked: [],
      };
    });

    render(<SettingsDevicesContent t={t} />);
    await screen.findByText("Desktop Windows 11");

    fireEvent.click(screen.getByText("web.settingsPopup.devices.pending.trust"));

    await waitFor(() => {
      expect(coreMocks.approveDevice).toHaveBeenCalledWith(
        "d-pending",
        "d-current",
        undefined,
        "wrapped-share",
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Approved extension")).toBeTruthy();
    });
    expect(screen.queryByText("web.settingsPopup.devices.pending.title")).toBeNull();
    expect(screen.queryByText("Desktop Windows 11")).toBeNull();
    expect(screen.getByText("Web Chrome")).toBeTruthy();
  });

  it("dismisses pending UI when approve returns pending_approval (waiting for extension)", async () => {
    authState.userId = "user-1";
    shareMocks.readVaultBundle.mockReturnValue({ device_share_b64: "bG9jYWw=" });
    let approved = false;
    coreMocks.approveDevice.mockImplementation(async () => {
      approved = true;
      return {
        device_id: "d-pending",
        status: "pending_approval",
      };
    });
    coreMocks.listDevices.mockImplementation(async () => ({
      devices: [trustedDevice()],
      pending: approved
        ? [
            pendingDevice({
              share_wrap_ed25519_public_key: "ZWQ=",
              share_wrap_pq_public_key: "cHE=",
              approved_at: "2026-01-01T00:01:00.000Z",
            }),
          ]
        : [
            pendingDevice({
              share_wrap_ed25519_public_key: "ZWQ=",
              share_wrap_pq_public_key: "cHE=",
            }),
          ],
      blocked: [],
    }));

    render(<SettingsDevicesContent t={t} />);
    await screen.findByText("Desktop Windows 11");
    fireEvent.click(screen.getByText("web.settingsPopup.devices.pending.trust"));

    await waitFor(() => {
      expect(coreMocks.approveDevice).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        "web.settingsPopup.devices.toast.approvedWaiting",
      );
    });
    await waitFor(() => {
      expect(screen.queryByText("web.settingsPopup.devices.pending.title")).toBeNull();
    });
    expect(screen.queryByText("Desktop Windows 11")).toBeNull();
  });

  it("disables Trust after click and ignores a second click until the request finishes", async () => {
    authState.userId = "user-1";
    shareMocks.readVaultBundle.mockReturnValue({ device_share_b64: "bG9jYWw=" });
    let resolveApprove: ((value: { device_id: string; status: string }) => void) | undefined;
    coreMocks.approveDevice.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveApprove = resolve;
        }),
    );
    coreMocks.listDevices.mockResolvedValue({
      devices: [trustedDevice()],
      pending: [
        pendingDevice({
          share_wrap_ed25519_public_key: "ZWQ=",
          share_wrap_pq_public_key: "cHE=",
        }),
      ],
      blocked: [],
    });

    render(<SettingsDevicesContent t={t} />);
    await screen.findByText("Desktop Windows 11");

    const trustButton = screen.getByRole("button", {
      name: "web.settingsPopup.devices.pending.trust",
    });
    fireEvent.click(trustButton);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "web.settingsPopup.devices.pending.trusting" })).toBeDisabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "web.settingsPopup.devices.pending.trusting" }));
    expect(coreMocks.approveDevice).toHaveBeenCalledTimes(1);

    resolveApprove?.({ device_id: "d-pending", status: "pending_approval" });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalled();
    });
  });

  it("re-enables Trust and shows an error when approve fails", async () => {
    authState.userId = "user-1";
    shareMocks.readVaultBundle.mockReturnValue({ device_share_b64: "bG9jYWw=" });
    coreMocks.approveDevice.mockRejectedValue(new Error("network down"));
    coreMocks.listDevices.mockResolvedValue({
      devices: [trustedDevice()],
      pending: [
        pendingDevice({
          share_wrap_ed25519_public_key: "ZWQ=",
          share_wrap_pq_public_key: "cHE=",
        }),
      ],
      blocked: [],
    });

    render(<SettingsDevicesContent t={t} />);
    await screen.findByText("Desktop Windows 11");
    fireEvent.click(screen.getByText("web.settingsPopup.devices.pending.trust"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
    });
    expect(
      screen.getByRole("button", { name: "web.settingsPopup.devices.pending.trust" }),
    ).not.toBeDisabled();
  });

  it("dismisses pending device via rejectDevice", async () => {
    coreMocks.listDevices
      .mockResolvedValueOnce({
        devices: [trustedDevice()],
        pending: [pendingDevice()],
        blocked: [],
      })
      .mockResolvedValueOnce({
        devices: [trustedDevice()],
        pending: [],
        blocked: [],
      });

    render(<SettingsDevicesContent t={t} />);
    await screen.findByText("Desktop Windows 11");

    fireEvent.click(screen.getByText("web.settingsPopup.devices.pending.notNow"));

    await waitFor(() => {
      expect(coreMocks.rejectDevice).toHaveBeenCalledWith(
        "d-pending",
        "d-current",
        "dismissed by user",
      );
    });
    await waitFor(() => {
      expect(coreMocks.listDevices).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByText("web.settingsPopup.devices.pending.title")).toBeNull();
    expect(screen.queryByText("Desktop Windows 11")).toBeNull();
  });

  it("retry reloads the device list after an error", async () => {
    coreMocks.listDevices
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({
        devices: [trustedDevice()],
        pending: [],
        blocked: [],
      });

    render(<SettingsDevicesContent t={t} />);

    expect(await screen.findByText("web.settingsPopup.devices.error.generic")).toBeTruthy();
    fireEvent.click(screen.getByText("web.settingsPopup.devices.retry"));

    expect(await screen.findByText("Web Chrome")).toBeTruthy();
    expect(coreMocks.listDevices).toHaveBeenCalledTimes(2);
  });

  it("disables revoke when public demo mode is enabled", async () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-pass" },
    });
    coreMocks.listDevices.mockResolvedValue({
      devices: [
        trustedDevice(),
        trustedDevice({
          device_id: "d-other",
          device_name: "Other laptop",
          device_fingerprint: "b".repeat(64),
          is_current: false,
        }),
      ],
      pending: [],
      blocked: [],
    });

    render(<SettingsDevicesContent t={t} />);

    expect(await screen.findByTestId("settings-devices-demo-hint")).toHaveTextContent(
      "web.demo.actionUnavailable",
    );
    expect(await screen.findByText("Other laptop")).toBeTruthy();
    const menus = screen.getAllByLabelText("web.settingsPopup.devices.actions.menu");
    const otherMenu = menus[menus.length - 1]!;
    fireEvent.pointerDown(otherMenu, { button: 0, ctrlId: 1 });
    fireEvent.keyDown(otherMenu, { key: "Enter" });
    const revoke = await screen.findByTestId("settings-device-revoke");
    expect(revoke).toHaveAttribute("data-disabled");
    expect(revoke).toHaveAttribute("title", "web.demo.actionUnavailable");
    fireEvent.click(revoke);
    expect(coreMocks.revokeDevice).not.toHaveBeenCalled();
  });
});
