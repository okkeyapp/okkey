import { ApiRequestError } from "@okkey/api";
import { formatWebMessage, webBundles, type WebLocale } from "@okkey/i18n";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SelfHostedFreePlanSection from "./SelfHostedFreePlanSection";

const { getStatus, requestChange, useCore, readSentAt, writeSentAt } = vi.hoisted(() => ({
  getStatus: vi.fn(),
  requestChange: vi.fn(),
  useCore: vi.fn(),
  readSentAt: vi.fn((): string | null => null),
  writeSentAt: vi.fn(),
}));

vi.mock("../../../../auth/AuthVaultContext", () => ({
  useAuthenticatedCoreClient: () => useCore(),
}));

vi.mock("./usePlanRequestProfile", () => ({
  usePlanRequestProfile: () => ({
    locale: "en" as const,
    region: null,
    email: "sasha@okkey.local",
  }),
}));

vi.mock("./licenseRequestSentAtStorage", () => ({
  readLicenseRequestSentAt: (...args: unknown[]) => readSentAt(...args),
  writeLicenseRequestSentAt: (...args: unknown[]) => writeSentAt(...args),
  formatLicenseRequestSentAt: (iso: string) => `fmt:${iso}`,
}));

describe("SelfHostedFreePlanSection", () => {
  beforeEach(() => {
    getStatus.mockReset();
    requestChange.mockReset();
    useCore.mockReset();
    useCore.mockReturnValue(null);
    readSentAt.mockReset();
    readSentAt.mockReturnValue(null);
    writeSentAt.mockReset();
  });

  it("shows FREE note + enterprise info CTA even when planTier prop is ENTERPRISE", () => {
    render(
      <SelfHostedFreePlanSection
        workspaceId="ws-1"
        planTier="ENTERPRISE"
        canRequest
        t={(key) => key}
      />,
    );

    expect(screen.getByText("web.workspaceSettings.plan.selfHosted.freeTitle")).toBeInTheDocument();
    expect(screen.getByText("plan.enterprise")).toBeInTheDocument();
    expect(
      screen.getByText("web.workspaceSettings.plan.selfHosted.requestStatusIdle"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestCta" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("web.workspaceSettings.plan.selfHosted.nonFreeTitle"),
    ).not.toBeInTheDocument();
  });

  describe("enterprise features list", () => {
    const FEATURE_PREFIX = "web.workspaceSettings.plan.selfHosted.enterpriseFeatures.";
    const EXPECTED_LABELS: Record<string, string> = {
      en: "Members as licensed",
      ru: "Участники по лицензии",
      de: "Mitglieder laut Lizenz",
      fr: "Membres selon la licence",
      nl: "Leden volgens licentie",
      es: "Miembros según la licencia",
      "pt-BR": "Membros conforme a licença",
    };

    it.each(Object.entries(EXPECTED_LABELS))(
      "shows the members-per-license label for locale %s",
      (locale, expected) => {
        const bundle = webBundles[locale as WebLocale] as Record<string, string>;
        expect(bundle[`${FEATURE_PREFIX}membersPerLicense`]).toBe(expected);
        expect(bundle[`${FEATURE_PREFIX}unlimitedMembers`]).toBeUndefined();
        const oldLabel = (webBundles.en as Record<string, string>)[`${FEATURE_PREFIX}unlimitedMembers`];
        expect(oldLabel).toBeUndefined();

        const { unmount } = render(
          <SelfHostedFreePlanSection
            workspaceId="ws-1"
            planTier="FREE"
            canRequest
            t={(key, values) => formatWebMessage(locale as WebLocale, key, values)}
          />,
        );

        expect(screen.getByText(expected)).toBeInTheDocument();
        const oldLabels = [
          "Unlimited members",
          "Неограниченные участники",
          "Unbegrenzte Mitglieder",
          "Membres illimités",
          "Onbeperkt aantal leden",
          "Miembros ilimitados",
          "Membros ilimitados",
        ];
        for (const label of oldLabels) {
          expect(screen.queryByText(label)).not.toBeInTheDocument();
        }
        expect(screen.queryByText(/membersPerLicense/)).not.toBeInTheDocument();
        expect(screen.queryByText(/unlimitedMembers/)).not.toBeInTheDocument();
        expect(screen.queryByText(/web\.workspaceSettings\./)).not.toBeInTheDocument();
        unmount();
      },
    );

    it("renders the new feature key with the identity translator", () => {
      render(
        <SelfHostedFreePlanSection
          workspaceId="ws-1"
          planTier="ENTERPRISE"
          canRequest
          t={(key) => key}
        />,
      );
      expect(screen.getByText(`${FEATURE_PREFIX}membersPerLicense`)).toBeInTheDocument();
      expect(screen.queryByText(`${FEATURE_PREFIX}unlimitedMembers`)).not.toBeInTheDocument();
    });
  });

  it("opens the same popup on mailto path (reply email + members) then mailto", async () => {
    let mailtoHref = "";
    const locationStub = {
      origin: "http://localhost",
      get href() {
        return mailtoHref || "http://localhost/";
      },
      set href(value: string) {
        mailtoHref = value;
      },
    };
    vi.stubGlobal("location", locationStub);

    getStatus.mockResolvedValue({
      submitted: false,
      sent_at: null,
      sales_email_deliverable: false,
      sales_email: "sales@example.com",
    });
    useCore.mockReturnValue({
      getWorkspacePlanChangeRequestStatus: getStatus,
      requestWorkspacePlanChange: requestChange,
    });

    render(
      <SelfHostedFreePlanSection
        workspaceId="ws-1"
        planTier="FREE"
        canRequest
        t={(key) => key}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestCta" }),
      ).toBeEnabled();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestCta" }),
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getAllByText("web.workspaceSettings.plan.selfHosted.requestTitle").length,
    ).toBeGreaterThan(0);

    const email = screen.getByLabelText("web.workspaceSettings.plan.request.emailLabel");
    fireEvent.change(email, { target: { value: "reply@okkey.local" } });
    const members = screen.getByLabelText("web.workspaceSettings.plan.request.memberCountLabel");
    fireEvent.change(members, { target: { value: "7" } });
    fireEvent.click(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestSubmit" }),
    );

    expect(mailtoHref.startsWith("mailto:sales@example.com?")).toBe(true);
    expect(mailtoHref).toContain("License%20request%3A%20ENTERPRISE");
    expect(mailtoHref).toContain("Requested%20plan%3A%20ENTERPRISE");
    expect(mailtoHref).toContain("Current%20plan%3A%20FREE");
    expect(mailtoHref).toContain("Deployment%3A%20self-hosted");
    expect(mailtoHref).toContain("Members%3A%207");
    expect(mailtoHref).toContain("Reply%20email%3A%20reply%40okkey.local");
    expect(mailtoHref).not.toMatch(/[?&](?:subject|body)=[^&]*\+/);
    expect(
      screen.getByText(/web\.workspaceSettings\.plan\.selfHosted\.requestStatusSent/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.request.sendAgain" }),
    ).toBeInTheDocument();

    vi.unstubAllGlobals();
  });

  it("shows sent status with send-again when SMTP deliverable and submitted", async () => {
    getStatus.mockResolvedValue({
      submitted: true,
      sent_at: "2026-10-22T12:00:00.000Z",
      sales_email_deliverable: true,
      sales_email: "sales@example.com",
    });
    useCore.mockReturnValue({
      getWorkspacePlanChangeRequestStatus: getStatus,
      requestWorkspacePlanChange: requestChange,
    });

    render(
      <SelfHostedFreePlanSection
        workspaceId="ws-1"
        planTier="FREE"
        canRequest
        t={(key) => key}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/web\.workspaceSettings\.plan\.selfHosted\.requestStatusSent/),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.request.sendAgain" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestCta" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("web.workspaceSettings.plan.request.successTitle"),
    ).not.toBeInTheDocument();
  });

  it("reopens full SMTP form on send again and allows another API submit", async () => {
    getStatus.mockResolvedValue({
      submitted: true,
      sent_at: "2026-10-22T12:00:00.000Z",
      sales_email_deliverable: true,
      sales_email: "sales@example.com",
    });
    requestChange.mockResolvedValue({ submitted: true });
    useCore.mockReturnValue({
      getWorkspacePlanChangeRequestStatus: getStatus,
      requestWorkspacePlanChange: requestChange,
    });

    render(
      <SelfHostedFreePlanSection
        workspaceId="ws-1"
        planTier="FREE"
        canRequest
        t={(key) => key}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "web.workspaceSettings.plan.request.sendAgain" }),
      ).toBeEnabled();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.request.sendAgain" }),
    );

    const email = screen.getByLabelText("web.workspaceSettings.plan.request.emailLabel");
    fireEvent.change(email, { target: { value: "reply@okkey.local" } });
    fireEvent.change(screen.getByLabelText("web.workspaceSettings.plan.request.memberCountLabel"), {
      target: { value: "3" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestSubmit" }),
    );

    await waitFor(() => {
      expect(requestChange).toHaveBeenCalledWith(
        "ws-1",
        expect.objectContaining({
          contact_email: "reply@okkey.local",
          workspace_member_count: 3,
        }),
      );
    });
  });

  it("shows localized rate-limit copy instead of raw RATE_LIMITED code", async () => {
    getStatus.mockResolvedValue({
      submitted: true,
      sent_at: "2026-10-22T12:00:00.000Z",
      sales_email_deliverable: true,
      sales_email: "sales@example.com",
    });
    requestChange.mockRejectedValue(
      new ApiRequestError(429, {
        error: "RATE_LIMITED",
        message: "license request daily limit exceeded",
        requestId: "req_1",
        details: { retryAfterSeconds: 3600 },
      }),
    );
    useCore.mockReturnValue({
      getWorkspacePlanChangeRequestStatus: getStatus,
      requestWorkspacePlanChange: requestChange,
    });

    render(
      <SelfHostedFreePlanSection
        workspaceId="ws-1"
        planTier="FREE"
        canRequest
        t={(key, values) =>
          values?.hours != null ? `${key}:${String(values.hours)}` : key
        }
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "web.workspaceSettings.plan.request.sendAgain" }),
      ).toBeEnabled();
    });
    fireEvent.click(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.request.sendAgain" }),
    );
    fireEvent.change(screen.getByLabelText("web.workspaceSettings.plan.request.emailLabel"), {
      target: { value: "reply@okkey.local" },
    });
    fireEvent.change(screen.getByLabelText("web.workspaceSettings.plan.request.memberCountLabel"), {
      target: { value: "3" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestSubmit" }),
    );

    // retryAfterSeconds: 3600 → ceil to 1 hour (not minutes).
    await waitFor(() => {
      expect(
        screen.getByText("web.workspaceSettings.plan.request.errorRateLimited:1"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/RATE_LIMITED/)).not.toBeInTheDocument();
    expect(screen.queryByText(/tomorrow/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/min/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.request.sendAgain" }),
    ).toBeDisabled();
  });

  it("shows the generic translated error instead of the API message", async () => {
    getStatus.mockResolvedValue({
      submitted: false,
      sent_at: null,
      sales_email_deliverable: true,
      sales_email: "sales@example.com",
    });
    requestChange.mockRejectedValue(
      new ApiRequestError(400, {
        error: "INVALID_REQUEST",
        message: "contact email is invalid",
        requestId: "req_2",
      }),
    );
    useCore.mockReturnValue({
      getWorkspacePlanChangeRequestStatus: getStatus,
      requestWorkspacePlanChange: requestChange,
    });

    render(
      <SelfHostedFreePlanSection
        workspaceId="ws-1"
        planTier="FREE"
        canRequest
        t={(key) => key}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestCta" }),
      ).toBeEnabled();
    });
    fireEvent.click(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestCta" }),
    );
    fireEvent.change(screen.getByLabelText("web.workspaceSettings.plan.request.emailLabel"), {
      target: { value: "reply@okkey.local" },
    });
    fireEvent.change(screen.getByLabelText("web.workspaceSettings.plan.request.memberCountLabel"), {
      target: { value: "3" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "web.workspaceSettings.plan.selfHosted.requestSubmit" }),
    );

    await waitFor(() => {
      expect(
        screen.getByText("web.workspaceSettings.plan.request.errorGeneric"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/contact email is invalid/)).not.toBeInTheDocument();
    expect(screen.queryByText(/INVALID_REQUEST/)).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
