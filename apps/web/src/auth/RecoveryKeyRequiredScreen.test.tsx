import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { enrollAccountRecoveryKey, ackAccountRecoveryKeyExport, downloadRecoveryKeyPdf, onEnrolled, onRetryStatus } =
  vi.hoisted(() => ({
    enrollAccountRecoveryKey: vi.fn(),
    ackAccountRecoveryKeyExport: vi.fn(),
    downloadRecoveryKeyPdf: vi.fn(),
    onEnrolled: vi.fn(),
    onRetryStatus: vi.fn(),
  }));

vi.mock("../locale/LocaleContext", () => ({
  useLocale: () => ({
    locale: "en" as const,
    setLocale: () => {},
    t: (key: string) => key,
  }),
}));

vi.mock("./AuthVaultContext", () => ({
  useAuthVault: () => ({
    accessToken: "access-token",
    vaultKey: new Uint8Array(32).fill(3),
  }),
}));

vi.mock("@okkey/crypto", () => ({
  initCrypto: vi.fn(async () => {}),
  generateRecoverySecret: vi.fn(async () => "WXYZ-ABCD-EFGH-IJKM"),
  recoveryPossessionPublicKey: vi.fn(async () => "cG9zc2Vzc2lvbi1wdWJsaWMta2V5LWJhc2U2NA=="),
  wrapVaultKeyWithRecoverySecret: vi.fn(async () => ({
    crypto_version: 2,
    algorithm: "xchacha20poly1305",
    payload: "blob",
    meta: {},
  })),
}));

vi.mock("../api/client", () => ({
  createAuthenticatedCoreClient: () => ({
    enrollAccountRecoveryKey,
    ackAccountRecoveryKeyExport,
  }),
}));

vi.mock("../components/settings/recoveryKeyPdf", () => ({
  downloadRecoveryKeyPdf: (...args: unknown[]) => downloadRecoveryKeyPdf(...args),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(() => "toast"),
    dismiss: vi.fn(),
  },
}));

import RecoveryKeyRequiredScreen from "./RecoveryKeyRequiredScreen";

describe("RecoveryKeyRequiredScreen", () => {
  beforeEach(() => {
    enrollAccountRecoveryKey.mockReset();
    ackAccountRecoveryKeyExport.mockReset();
    downloadRecoveryKeyPdf.mockReset();
    onEnrolled.mockReset();
    onRetryStatus.mockReset();
    enrollAccountRecoveryKey.mockResolvedValue({});
    ackAccountRecoveryKeyExport.mockResolvedValue({});
    downloadRecoveryKeyPdf.mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn(async () => {}),
      },
    });
  });

  it("keeps Continue disabled until the recovery key is copied", async () => {
    render(
      <RecoveryKeyRequiredScreen
        phase="required"
        onRetryStatus={onRetryStatus}
        onEnrolled={onEnrolled}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "auth.recovery.required.create" }));
    expect(await screen.findByText("WXYZ-ABCD-EFGH-IJKM")).toBeTruthy();

    const next = screen.getByRole("button", { name: "auth.registration.recovery.next" });
    expect(next).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "auth.registration.recovery.copy" }));
    await waitFor(() => {
      expect(ackAccountRecoveryKeyExport).toHaveBeenCalledTimes(1);
      expect(next).toBeEnabled();
    });

    fireEvent.click(next);
    expect(onEnrolled).toHaveBeenCalledTimes(1);
  });

  it("enables Continue after downloading the recovery PDF", async () => {
    render(
      <RecoveryKeyRequiredScreen
        phase="required"
        onRetryStatus={onRetryStatus}
        onEnrolled={onEnrolled}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "auth.recovery.required.create" }));
    const next = await screen.findByRole("button", { name: "auth.registration.recovery.next" });
    expect(next).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "auth.registration.recovery.downloadPdf" }));
    await waitFor(() => {
      expect(downloadRecoveryKeyPdf).toHaveBeenCalledTimes(1);
      expect(ackAccountRecoveryKeyExport).toHaveBeenCalledTimes(1);
      expect(next).toBeEnabled();
    });
  });

  it("shows retry when recovery status cannot be loaded", () => {
    render(
      <RecoveryKeyRequiredScreen
        phase="unavailable"
        onRetryStatus={onRetryStatus}
        onEnrolled={onEnrolled}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "auth.registration.recovery.retryEnroll" }));
    expect(onRetryStatus).toHaveBeenCalledTimes(1);
    expect(onEnrolled).not.toHaveBeenCalled();
  });
});
