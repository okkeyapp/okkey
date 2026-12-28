import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetPublicDemoConfigCache,
  setPublicDemoConfigForTests,
} from "../../../demo/publicDemoConfig";
import ServerMailSettingsBlock from "./ServerMailSettingsBlock";

const coreMock = vi.hoisted(() => ({
  getServerMailSettings: vi.fn(),
  updateServerMailSettings: vi.fn(),
  sendServerMailTestEmail: vi.fn(),
}));

const authMock = vi.hoisted(() => ({
  profile: { email: "me@example.com" } as { email: string } | null,
}));

vi.mock("../../../auth/AuthVaultContext", () => ({
  useAuthenticatedCoreClient: () => coreMock,
  useAuthVault: () => ({ profile: authMock.profile }),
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

const workspaceId = "1000000000000000100";
const t = (key: string) => key;

function mailResponse(overrides: Record<string, unknown> = {}) {
  return {
    smtp_host: "smtp.example.com",
    smtp_port: 587,
    smtp_tls_mode: "starttls" as const,
    smtp_username: "mailer",
    email_from: "no-reply@example.com",
    public_app_url: "https://vault.example",
    password_set: true,
    password_unreadable: false,
    smtp_active: true,
    smtp_verified_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("ServerMailSettingsBlock", () => {
  beforeEach(() => {
    authMock.profile = { email: "me@example.com" };
    resetPublicDemoConfigCache();
    setPublicDemoConfigForTests({ status: "disabled" });
    coreMock.getServerMailSettings.mockReset();
    coreMock.updateServerMailSettings.mockReset();
    coreMock.sendServerMailTestEmail.mockReset();
    coreMock.getServerMailSettings.mockResolvedValue(mailResponse());
    coreMock.updateServerMailSettings.mockResolvedValue(
      mailResponse({ smtp_active: false, smtp_verified_at: null }),
    );
    coreMock.sendServerMailTestEmail.mockResolvedValue(mailResponse());
  });

  it("shows change-password + clear controls when a password is saved", async () => {
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    expect(await screen.findByTestId("server-mail-settings")).toBeInTheDocument();
    expect(screen.getByTestId("server-mail-change-password")).toBeInTheDocument();
    expect(screen.getByTestId("server-mail-clear-password")).toBeInTheDocument();
    expect(screen.queryByTestId("server-mail-password")).not.toBeInTheDocument();
    expect(screen.getByTestId("server-mail-status")).toHaveTextContent(
      "web.workspaceSettings.serverMail.statusActive",
    );
  });

  it("keeps the test button enabled and does not autosave on blur", async () => {
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    const host = await screen.findByLabelText("web.workspaceSettings.serverMail.smtpHost");
    const testButton = screen.getByTestId("server-mail-test");
    expect(testButton).not.toBeDisabled();
    fireEvent.change(host, { target: { value: "smtp.okkey.local" } });
    fireEvent.blur(host);
    expect(coreMock.updateServerMailSettings).not.toHaveBeenCalled();
    expect(testButton).not.toBeDisabled();
  });

  it("collapses the password field back to buttons on blur", async () => {
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    fireEvent.click(await screen.findByTestId("server-mail-change-password"));
    const password = screen.getByTestId("server-mail-password");
    fireEvent.change(password, { target: { value: "new-secret" } });
    fireEvent.blur(password);
    expect(screen.queryByTestId("server-mail-password")).not.toBeInTheDocument();
    expect(screen.getByTestId("server-mail-change-password")).toBeInTheDocument();
  });

  it("keeps edited values after a successful test save", async () => {
    const { toast } = await import("sonner");
    coreMock.sendServerMailTestEmail.mockImplementation(async (_id, body) =>
      mailResponse({
        smtp_host: body.smtp_host,
        smtp_active: true,
        smtp_verified_at: "2026-02-01T00:00:00.000Z",
      }),
    );
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    const host = await screen.findByLabelText("web.workspaceSettings.serverMail.smtpHost");
    fireEvent.change(host, { target: { value: "smtp.okkey.local" } });
    fireEvent.click(screen.getByTestId("server-mail-test"));
    await waitFor(() => {
      expect(coreMock.sendServerMailTestEmail).toHaveBeenCalled();
    });
    expect(toast.success).toHaveBeenCalledWith("web.workspaceSettings.serverMail.testSuccess");
    expect(host).toHaveValue("smtp.okkey.local");
  });

  it("shows failed callout and save-anyway after a failed test", async () => {
    coreMock.sendServerMailTestEmail.mockRejectedValue(new Error("connect ECONNREFUSED"));
    coreMock.updateServerMailSettings.mockImplementation(async (_id, body) =>
      mailResponse({
        smtp_host: body.smtp_host,
        smtp_active: false,
        smtp_verified_at: null,
      }),
    );
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    const host = await screen.findByLabelText("web.workspaceSettings.serverMail.smtpHost");
    fireEvent.change(host, { target: { value: "bad.example" } });
    fireEvent.click(screen.getByTestId("server-mail-test"));
    expect(await screen.findByTestId("server-mail-test-failed")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("server-mail-save-anyway"));
    await waitFor(() => {
      expect(coreMock.updateServerMailSettings).toHaveBeenCalled();
    });
    expect(host).toHaveValue("bad.example");
  });

  it("leaves the sender field empty when the API returns no sender", async () => {
    coreMock.getServerMailSettings.mockResolvedValue(mailResponse({ email_from: "" }));
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    const from = await screen.findByLabelText("web.workspaceSettings.serverMail.emailFrom");
    expect(from).toHaveValue("");
    expect(from).toHaveAttribute("placeholder", "no-reply@example.com");
  });

  it("prefills an editable recipient with the current user email and sends it", async () => {
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    const recipient = await screen.findByLabelText("web.setupWizard.mailRecipient");
    expect(recipient).toHaveValue("me@example.com");
    fireEvent.change(recipient, { target: { value: "other@example.com" } });
    expect(recipient).toHaveValue("other@example.com");
    fireEvent.click(screen.getByTestId("server-mail-test"));
    await waitFor(() => {
      expect(coreMock.sendServerMailTestEmail).toHaveBeenCalledWith(
        workspaceId,
        expect.objectContaining({ recipient_email: "other@example.com" }),
      );
    });
  });

  it("leaves the recipient empty when the user email is unknown", async () => {
    authMock.profile = null;
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    expect(await screen.findByLabelText("web.setupWizard.mailRecipient")).toHaveValue("");
  });

  it("highlights an empty sender and does not send the test", async () => {
    coreMock.getServerMailSettings.mockResolvedValue(mailResponse({ email_from: "" }));
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    const from = await screen.findByLabelText("web.workspaceSettings.serverMail.emailFrom");
    fireEvent.click(screen.getByTestId("server-mail-test"));
    expect(from).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("web.setupWizard.mailRecipient")).not.toHaveAttribute("aria-invalid");
    expect(coreMock.sendServerMailTestEmail).not.toHaveBeenCalled();
  });

  it("highlights an invalid recipient and does not send the test", async () => {
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    const recipient = await screen.findByLabelText("web.setupWizard.mailRecipient");
    fireEvent.change(recipient, { target: { value: "not-an-email" } });
    fireEvent.click(screen.getByTestId("server-mail-test"));
    expect(recipient).toHaveAttribute("aria-invalid", "true");
    expect(coreMock.sendServerMailTestEmail).not.toHaveBeenCalled();
  });

  it("marks password cleared when trash is pressed", async () => {
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);
    fireEvent.click(await screen.findByTestId("server-mail-clear-password"));
    expect(screen.getByTestId("server-mail-password")).toHaveValue("");
    expect(screen.getByTestId("server-mail-test")).not.toBeDisabled();
  });

  it("disables SMTP controls when public demo mode is enabled", async () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-pass" },
    });
    render(<ServerMailSettingsBlock workspaceId={workspaceId} t={t} canPut />);

    expect(await screen.findByTestId("server-mail-demo-hint")).toHaveTextContent(
      "web.demo.actionUnavailable",
    );
    expect(screen.getByLabelText("web.workspaceSettings.serverMail.smtpHost")).toBeDisabled();
    expect(screen.getByTestId("server-mail-test")).toBeDisabled();
    fireEvent.click(screen.getByTestId("server-mail-test"));
    expect(coreMock.sendServerMailTestEmail).not.toHaveBeenCalled();
  });
});
