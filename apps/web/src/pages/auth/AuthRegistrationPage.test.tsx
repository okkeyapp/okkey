import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  navigate,
  enrollAccountRecoveryKey,
  ackAccountRecoveryKeyExport,
  downloadRecoveryKeyPdf,
  completeRegistration,
} = vi.hoisted(() => ({
    completeRegistration: vi.fn(),
    navigate: vi.fn(),
    enrollAccountRecoveryKey: vi.fn(),
    ackAccountRecoveryKeyExport: vi.fn(),
    downloadRecoveryKeyPdf: vi.fn(),
  }));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useNavigate: () => navigate,
  };
});

vi.mock("../../locale/LocaleContext", () => ({
  useLocale: () => ({
    locale: "en" as const,
    setLocale: () => {},
    t: (key: string) => key,
  }),
}));

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({
    authClient: {
      completeRegistration,
    },
    registrationAuthStateId: "auth-state",
    profile: { email: "new@example.com" },
    saveVaultBundle: vi.fn(),
    updateLocalProfile: vi.fn(),
    setRegistrationAuthStateId: vi.fn(),
    clearEmailLoginFlow: vi.fn(),
    logout: vi.fn(),
    accessToken: null,
  }),
}));

vi.mock("@okkey/crypto", () => ({
  initCrypto: vi.fn(async () => {}),
  buildRegistrationCryptoArtifacts: vi.fn(async () => ({
    vaultKey: new Uint8Array(32),
    deviceShare: new Uint8Array(32),
    wrappedDeviceShare: new Uint8Array([9, 9, 9, 9]),
    shareWrap: {
      ed25519Seed: new Uint8Array(32),
      ed25519PublicKey: new Uint8Array(32),
      mlkemDecapsulationKey: new Uint8Array(8),
      mlkemEncapsulationKey: new Uint8Array(8),
    },
    serverKeyShare: new Uint8Array(32),
  })),
  registrationArtifactsToWire: vi.fn(() => ({
    user_public_key: "pk",
    user_public_pq_key: "pq",
    user_public_mldsa_key: "mldsa",
    user_public_x25519_key: "x25519",
    encrypted_private_key: {
      crypto_version: 2,
      algorithm: "opaque",
      payload: "aa",
      meta: {},
    },
    server_key_share: "c2hhcmU=",
    password_kdf_salt: "c2FsdA==",
    password_kdf_params_version: 2,
  })),
  generateRecoverySecret: vi.fn(async () => "ABCD-EFGH-IJKM"),
  recoveryPossessionPublicKey: vi.fn(async () => "cG9zc2Vzc2lvbi1wdWJsaWMta2V5LWJhc2U2NA=="),
  wrapVaultKeyWithRecoverySecret: vi.fn(async () => ({
    crypto_version: 2,
    algorithm: "xchacha20poly1305",
    payload: "blob",
    meta: {},
  })),
  wipeBytes: vi.fn(),
  deriveLoginKey: vi.fn(async () => new Uint8Array(32)),
}));

vi.mock("../../api/client", () => ({
  createAuthenticatedCoreClient: () => ({
    enrollAccountRecoveryKey,
    ackAccountRecoveryKeyExport,
  }),
}));

vi.mock("../../auth/completeExtensionAuthHandoff", () => ({
  completeExtensionAuthHandoffIfPending: vi.fn(async () => false),
}));

vi.mock("../../components/settings/recoveryKeyPdf", () => ({
  downloadRecoveryKeyPdf,
}));

vi.mock("../../auth/localVaultBundle", () => ({
  finalizePendingVaultBundle: vi.fn(),
}));

vi.mock("../../auth/registrationX25519Attestation", () => ({
  buildRegistrationX25519Attestation: vi.fn(async () => ({
    user_id: "1234567890123456789",
    user_public_x25519_key_signature: "c2ln",
  })),
}));

vi.mock("../../auth/deviceSigningKey", () => ({
  ensureDeviceSigningPublicKey: vi.fn(async () => btoa("pub-key-32-bytes-pad!!!!!!")),
}));

vi.mock("@okkey/vault", () => ({
  persistSplitKeyShareWrapKey: vi.fn(async () => undefined),
  clearSplitKeyShareWrapKey: vi.fn(async () => undefined),
}));

vi.mock("./registrationErrors", () => ({
  registrationErrorI18nKey: () => "auth.registration.errorGeneric",
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(() => "toast"),
    dismiss: vi.fn(),
  },
}));

import AuthRegistrationPage from "./AuthRegistrationPage";

function renderPage() {
  return render(
    <MemoryRouter>
      <AuthRegistrationPage />
    </MemoryRouter>,
  );
}

async function submitRegistration() {
  fireEvent.change(screen.getByLabelText("auth.registration.firstName"), {
    target: { value: "Ada" },
  });
  fireEvent.change(screen.getByLabelText("auth.registration.lastName"), {
    target: { value: "Lovelace" },
  });
  fireEvent.change(screen.getByLabelText("auth.registration.masterPassword"), {
    target: { value: "correct horse" },
  });
  fireEvent.change(screen.getByLabelText("auth.registration.repeatMasterPassword"), {
    target: { value: "correct horse" },
  });
  fireEvent.click(screen.getByRole("button", { name: "auth.registration.submit" }));
}

describe("AuthRegistrationPage master password length", () => {
  beforeEach(() => {
    navigate.mockReset();
  });

  it("keeps Register disabled until the master password has 12 characters", () => {
    renderPage();
    fireEvent.change(screen.getByLabelText("auth.registration.firstName"), {
      target: { value: "Ada" },
    });
    fireEvent.change(screen.getByLabelText("auth.registration.lastName"), {
      target: { value: "Lovelace" },
    });
    fireEvent.change(screen.getByLabelText("auth.registration.masterPassword"), {
      target: { value: "12345678901" },
    });
    fireEvent.change(screen.getByLabelText("auth.registration.repeatMasterPassword"), {
      target: { value: "12345678901" },
    });
    const submit = screen.getByRole("button", { name: "auth.registration.submit" });
    expect(submit).toBeDisabled();
    expect(screen.getByText("auth.registration.reqPasswordLength")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("auth.registration.masterPassword"), {
      target: { value: "123456789012" },
    });
    fireEvent.change(screen.getByLabelText("auth.registration.repeatMasterPassword"), {
      target: { value: "123456789012" },
    });
    expect(submit).toBeEnabled();
  });
});

describe("AuthRegistrationPage recovery key", () => {
  beforeEach(() => {
    completeRegistration.mockReset();
    completeRegistration.mockResolvedValue({
      access_token: "access-token",
      expires_at: "2026-01-01T00:00:00.000Z",
      user_id: "42",
      token_type: "Bearer",
    });
    navigate.mockReset();
    enrollAccountRecoveryKey.mockReset();
    ackAccountRecoveryKeyExport.mockReset();
    downloadRecoveryKeyPdf.mockReset();
    ackAccountRecoveryKeyExport.mockResolvedValue({});
    downloadRecoveryKeyPdf.mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn(async () => {}),
      },
    });
  });

  it("sends user_id and the X25519 attestation signature in the registration request", async () => {
    enrollAccountRecoveryKey.mockResolvedValue({});
    renderPage();
    await submitRegistration();
    await screen.findByRole("button", { name: "auth.registration.recovery.next" });

    expect(completeRegistration).toHaveBeenCalledTimes(1);
    const body = completeRegistration.mock.calls[0][0];
    expect(body.user_public_x25519_key).toBe("x25519");
    expect(body.user_id).toBe("1234567890123456789");
    expect(body.user_public_x25519_key_signature).toBe("c2ln");
  });

  it("keeps Continue disabled until the key is copied or the PDF is downloaded", async () => {
    enrollAccountRecoveryKey.mockResolvedValue({});
    renderPage();
    await submitRegistration();

    const next = await screen.findByRole("button", { name: "auth.registration.recovery.next" });
    expect(next).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "auth.registration.recovery.copy" }));
    await waitFor(() => {
      expect(next).toBeEnabled();
    });
  });

  it("keeps Continue disabled until export ack resolves after copy", async () => {
    enrollAccountRecoveryKey.mockResolvedValue({});
    let resolveAck: ((value: unknown) => void) | undefined;
    ackAccountRecoveryKeyExport.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAck = resolve;
        }),
    );
    renderPage();
    await submitRegistration();

    const next = await screen.findByRole("button", { name: "auth.registration.recovery.next" });
    fireEvent.click(screen.getByRole("button", { name: "auth.registration.recovery.copy" }));
    await waitFor(() => {
      expect(ackAccountRecoveryKeyExport).toHaveBeenCalled();
    });
    expect(next).toBeDisabled();

    resolveAck?.({});
    await waitFor(() => {
      expect(next).toBeEnabled();
    });
  });

  it("enables Continue after the recovery PDF is downloaded", async () => {
    enrollAccountRecoveryKey.mockResolvedValue({});
    renderPage();
    await submitRegistration();
    const next = await screen.findByRole("button", { name: "auth.registration.recovery.next" });
    expect(next).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "auth.registration.recovery.downloadPdf" }));
    await waitFor(() => {
      expect(next).toBeEnabled();
    });
  });

  it("acks the recovery export once when the key is copied and then downloaded", async () => {
    enrollAccountRecoveryKey.mockResolvedValue({});
    renderPage();
    await submitRegistration();
    const next = await screen.findByRole("button", { name: "auth.registration.recovery.next" });
    fireEvent.click(screen.getByRole("button", { name: "auth.registration.recovery.copy" }));
    await waitFor(() => {
      expect(next).toBeEnabled();
    });
    expect(ackAccountRecoveryKeyExport).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "auth.registration.recovery.downloadPdf" }));
    await waitFor(() => {
      expect(downloadRecoveryKeyPdf).toHaveBeenCalledTimes(1);
    });
    expect(ackAccountRecoveryKeyExport).toHaveBeenCalledTimes(1);
  });

  it("stays on the enroll-failed step without navigating when recovery enroll fails", async () => {
    enrollAccountRecoveryKey.mockRejectedValue(new Error("enroll failed"));
    renderPage();
    await submitRegistration();

    expect(
      await screen.findByRole("button", { name: "auth.registration.recovery.retryEnroll" }),
    ).toBeTruthy();
    expect(screen.getAllByText("auth.registration.recovery.errorEnroll").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "auth.registration.recovery.next" })).toBeNull();
    expect(screen.queryByText("ABCD-EFGH-IJKM")).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("retries enroll-only and shows the recovery key after a successful retry", async () => {
    enrollAccountRecoveryKey
      .mockRejectedValueOnce(new Error("enroll failed"))
      .mockResolvedValueOnce({});
    renderPage();
    await submitRegistration();

    const retry = await screen.findByRole("button", {
      name: "auth.registration.recovery.retryEnroll",
    });
    fireEvent.click(retry);

    expect(await screen.findByText("ABCD-EFGH-IJKM")).toBeTruthy();
    expect(enrollAccountRecoveryKey).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "auth.registration.recovery.next" })).toBeDisabled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("keeps Try again available after a repeated enroll failure", async () => {
    enrollAccountRecoveryKey.mockRejectedValue(new Error("enroll failed"));
    renderPage();
    await submitRegistration();

    const retry = await screen.findByRole("button", {
      name: "auth.registration.recovery.retryEnroll",
    });
    fireEvent.click(retry);

    await waitFor(() => {
      expect(enrollAccountRecoveryKey).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByRole("button", { name: "auth.registration.recovery.retryEnroll" }),
    ).toBeEnabled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
