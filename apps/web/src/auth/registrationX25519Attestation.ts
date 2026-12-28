import {
  buildX25519IdentityAttestationMessage,
  decryptUserIdentityFromEncryptedBlob,
  ed25519Sign,
  wipeBytes,
} from "@okkey/crypto";
import { generateEntityId, type RegisterCompleteRequestDto } from "@okkey/types";

import { base64ToBytes, bytesToBase64 } from "./base64";

export type RegistrationX25519AttestationFields = Required<
  Pick<RegisterCompleteRequestDto, "user_id" | "user_public_x25519_key_signature">
>;

/**
 * Builds the registration fields that let the API store the dedicated X25519
 * public key at INSERT: a client-chosen snowflake user id and an Ed25519
 * attestation over `userId + x25519PublicKey`.
 *
 * Returns `null` when signing cannot run; the caller then registers without
 * the fields and relies on the post-registration publish fallback.
 */
export async function buildRegistrationX25519Attestation(input: {
  vaultKey: Uint8Array;
  encryptedPrivateKeyPayload: string;
  userPublicX25519KeyB64: string;
}): Promise<RegistrationX25519AttestationFields | null> {
  let identity: Awaited<ReturnType<typeof decryptUserIdentityFromEncryptedBlob>> | null = null;
  try {
    identity = await decryptUserIdentityFromEncryptedBlob(
      input.vaultKey,
      input.encryptedPrivateKeyPayload,
    );
    const userId = generateEntityId();
    const message = buildX25519IdentityAttestationMessage({
      userId,
      x25519PublicKey: base64ToBytes(input.userPublicX25519KeyB64),
    });
    const signature = ed25519Sign(identity.ed25519SecretKey, message);
    return {
      user_id: userId,
      user_public_x25519_key_signature: bytesToBase64(signature),
    };
  } catch {
    return null;
  } finally {
    if (identity) {
      wipeBytes(identity.ed25519SecretKey);
      wipeBytes(identity.mlkem768DecapsulationKey);
      if (identity.mldsa65Seed) {
        wipeBytes(identity.mldsa65Seed);
      }
      if (identity.x25519SecretKey) {
        wipeBytes(identity.x25519SecretKey);
      }
    }
  }
}
