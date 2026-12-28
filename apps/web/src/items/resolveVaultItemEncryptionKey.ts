import type { CoreClient } from "@okkey/api";
import type { EncryptedBlobDto, Vault } from "@okkey/types";
import { ApiRequestError } from "@okkey/api";
import {
  decryptUserIdentityFromEncryptedBlob,
  unwrapVaultKeyForSelf,
} from "@okkey/crypto";
import {
  publishedIdentityPubsFromVaultKeyResponse,
  upgradeVaultKeyWrapToX25519IfNeeded,
} from "@okkey/vault";

import { readVaultBundle } from "../auth/localVaultBundle";

/**
 * Resolves the 32-byte key used to encrypt vault item payloads.
 * Personal vaults use the account split-key material; shared vaults unwrap a hybrid-wrapped key.
 * Legacy wraps are lazily re-issued under dedicated X25519 when the identity is published.
 */
export async function resolveVaultItemEncryptionKey(input: {
  vault: Vault;
  accountVaultKey: Uint8Array;
  core: CoreClient;
  /** Optional pre-decrypted identity; when omitted, loaded from the local vault bundle. */
  identity?: {
    ed25519SecretKey: Uint8Array;
    mlkem768DecapsulationKey: Uint8Array;
    x25519SecretKey?: Uint8Array | null;
  };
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
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 404) {
      throw new Error("VAULT_KEY_NOT_FOUND");
    }
    throw error;
  }

  let identity = input.identity;
  if (!identity) {
    const bundle = readVaultBundle(input.userId ?? null);
    if (!bundle) {
      throw new Error("VAULT_IDENTITY_BUNDLE_MISSING");
    }
    identity = await decryptUserIdentityFromEncryptedBlob(
      input.accountVaultKey,
      bundle.encrypted_private_key.payload,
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
