import { beforeEach, describe, expect, it, vi } from "vitest";

const uploadX25519IdentityKey = vi.fn(async () => undefined);
const ensureX25519IdentityOnUnlock = vi.fn(async (input: { bundle: unknown }) => input.bundle);
const readVaultBundle = vi.fn();
const writeVaultBundle = vi.fn();

vi.mock("../api/client", () => ({
  createAuthenticatedCoreClient: () => ({ uploadX25519IdentityKey }),
}));

vi.mock("@okkey/vault", async () => {
  const actual = await vi.importActual<typeof import("@okkey/vault")>("@okkey/vault");
  return {
    ...actual,
    ensureX25519IdentityOnUnlock,
  };
});

vi.mock("./localVaultBundle", () => ({
  readVaultBundle,
  writeVaultBundle,
}));

describe("publishX25519IdentityAfterRegistration", () => {
  beforeEach(() => {
    uploadX25519IdentityKey.mockClear();
    ensureX25519IdentityOnUnlock.mockClear();
    readVaultBundle.mockReset();
    writeVaultBundle.mockReset();
  });

  it("publishes via ensureX25519IdentityOnUnlock with the bootstrap token", async () => {
    const bundle = {
      encrypted_private_key: {
        crypto_version: 2,
        algorithm: "xchacha20-poly1305",
        payload: "abc",
      },
      device_share_b64: "dev",
      password_kdf_salt_b64: "salt",
      password_kdf_params_version: 1,
    };
    readVaultBundle.mockReturnValue(bundle);
    ensureX25519IdentityOnUnlock.mockImplementation(async (input) => {
      await input.upload({
        public_key: "pk",
        public_key_signature: "sig",
        encrypted_private_key: bundle.encrypted_private_key,
        signature: "upload-sig",
      });
      return input.bundle;
    });

    const { publishX25519IdentityAfterRegistration } = await import(
      "./publishX25519AfterRegistration"
    );
    await publishX25519IdentityAfterRegistration({
      userId: "1000000000000000001",
      vaultKey: new Uint8Array(32).fill(1),
      accessToken: "bootstrap-token",
    });

    expect(ensureX25519IdentityOnUnlock).toHaveBeenCalledTimes(1);
    expect(uploadX25519IdentityKey).toHaveBeenCalledTimes(1);
    expect(uploadX25519IdentityKey.mock.calls[0]?.[0]).toMatchObject({
      public_key: "pk",
      public_key_signature: "sig",
      signature: "upload-sig",
    });
  });

  it("no-ops when the local vault bundle is missing", async () => {
    readVaultBundle.mockReturnValue(null);
    const { publishX25519IdentityAfterRegistration } = await import(
      "./publishX25519AfterRegistration"
    );
    await publishX25519IdentityAfterRegistration({
      userId: "1000000000000000001",
      vaultKey: new Uint8Array(32).fill(1),
      accessToken: "bootstrap-token",
    });
    expect(ensureX25519IdentityOnUnlock).not.toHaveBeenCalled();
  });
});
