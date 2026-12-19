import { ensureX25519IdentityOnUnlock, type StoredVaultBundle } from "@okkey/vault";

import { createAuthenticatedCoreClient } from "../api/client";
import { readVaultBundle, writeVaultBundle } from "./localVaultBundle";

/**
 * Publish the dedicated X25519 identity key right after registration.
 * Registration does not store an unverified `user_public_x25519_key`; the
 * bootstrap token may call `POST /account/identity/x25519-key` with a
 * userId-bound Ed25519 attestation (same verification as a full session).
 */
export async function publishX25519IdentityAfterRegistration(input: {
  userId: string;
  vaultKey: Uint8Array;
  accessToken: string;
  /** When omitted, reads the finalized local vault bundle for `userId`. */
  bundle?: StoredVaultBundle | null;
}): Promise<void> {
  const bundle = input.bundle ?? readVaultBundle(input.userId);
  if (!bundle) {
    return;
  }
  const core = createAuthenticatedCoreClient(input.accessToken);
  const next = await ensureX25519IdentityOnUnlock({
    userId: input.userId,
    vaultKey: input.vaultKey,
    bundle,
    upload: async (body) => {
      await core.uploadX25519IdentityKey(body);
    },
  });
  if (next.encrypted_private_key.payload !== bundle.encrypted_private_key.payload) {
    writeVaultBundle(next, input.userId);
  }
}
