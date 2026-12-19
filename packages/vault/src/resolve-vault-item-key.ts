import type { CoreClient } from "@okkey/api";
import { ApiRequestError } from "@okkey/api";
import {
  decryptUserIdentityFromEncryptedBlob,
  unwrapVaultKeyForSelf,
} from "@okkey/crypto";
import type { EncryptedBlobDto, Vault } from "@okkey/types";

import {
  publishedIdentityPubsFromVaultKeyResponse,
  upgradeVaultKeyWrapToX25519IfNeeded,
} from "./x25519-wrap-upgrade.js";

export type VaultIdentityKeys = {
  ed25519SecretKey: Uint8Array;
  mlkem768DecapsulationKey: Uint8Array;
  /** Dedicated X25519 secret for `per_user_x25519_v1` wraps. */
  x25519SecretKey?: Uint8Array | null;
};

/**
 * Resolves the 32-byte key used to encrypt vault item payloads.
 * Personal vaults use the account split-key; shared vaults unwrap a hybrid-wrapped key.
 * Identity must be provided (no localStorage coupling) — load via decryptUserIdentityFromEncryptedBlob.
 *
 * When the caller's verified X25519 identity is available, a legacy wrap is
 * re-issued as `per_user_x25519_v1` and saved (best-effort).
 */
export async function resolveVaultItemEncryptionKey(input: {
  vault: Vault;
  accountVaultKey: Uint8Array;
  core: CoreClient;
  identity?: VaultIdentityKeys;
  /** When identity is omitted, decrypt from this encrypted private key blob. */
  encryptedPrivateKeyPayload?: string;
  userId?: string | null;
}): Promise<Uint8Array> {
  if (input.vault.isPersonal) {
    return input.accountVaultKey;
  }

  let encryptedVaultKey: EncryptedBlobDto;
  let keyResponse: Awaited<ReturnType<CoreClient["getVaultKey"]>>;
  try {
    keyResponse = await input.core.getVaultKey(input.vault.id);
    encryptedVaultKey = keyResponse.encryptedVaultKey;
  } catch (error: unknown) {
    if (error instanceof ApiRequestError && error.status === 404) {
      throw new Error("VAULT_KEY_NOT_FOUND");
    }
    throw error;
  }

  let identity = input.identity;
  if (!identity) {
    if (!input.encryptedPrivateKeyPayload) {
      throw new Error("VAULT_IDENTITY_BUNDLE_MISSING");
    }
    identity = await decryptUserIdentityFromEncryptedBlob(
      input.accountVaultKey,
      input.encryptedPrivateKeyPayload,
    );
  }

  const vaultKey = await unwrapVaultKeyForSelf({
    encryptedVaultKey,
    recipientPrivateKey: identity.ed25519SecretKey,
    recipientPqPrivateKey: identity.mlkem768DecapsulationKey,
    recipientX25519PrivateKey: identity.x25519SecretKey ?? null,
  });

  const userId = input.userId?.trim() ?? "";
  if (userId && typeof input.core.replaceOwnVaultKey === "function") {
    const pubs = publishedIdentityPubsFromVaultKeyResponse({
      userId,
      publicKey: keyResponse.publicKey,
      publicPqKey: keyResponse.publicPqKey,
      publicX25519Key: keyResponse.publicX25519Key,
      publicX25519KeySignature: keyResponse.publicX25519KeySignature,
    });
    void upgradeVaultKeyWrapToX25519IfNeeded({
      encryptedVaultKey,
      vaultKeyPlaintext: vaultKey,
      identity,
      pubs,
      replace: async (upgraded) => {
        await input.core.replaceOwnVaultKey(input.vault.id, { encryptedVaultKey: upgraded });
      },
    }).catch(() => {
      /* Open path must not fail when lazy rewrap cannot run. */
    });
  }

  return vaultKey;
}
