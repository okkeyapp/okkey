import {
  openStoredSplitKeyShareB,
  rewrapSplitKeyShareBToV2,
  wipeBytes,
} from "@okkey/crypto";
import { loadSplitKeyShareWrapKey } from "@okkey/vault";

import { base64ToBytes, bytesToBase64 } from "./base64";
import { readVaultBundle, writeVaultBundle } from "./localVaultBundle";

/** Open share B from a vault bundle. Legacy 32-byte shares do not need a wrap key. */
export async function openBundleDeviceShare(
  userId: string | null,
  shareB64: string,
): Promise<Uint8Array> {
  const stored = base64ToBytes(shareB64);
  const keys = userId ? await loadSplitKeyShareWrapKey(userId) : null;
  const opened = await openStoredSplitKeyShareB({
    stored,
    recipientEd25519Seed: keys?.ed25519Seed,
    recipientMlkemDecapsulationKey: keys?.mlkemDecapsulationKey,
    recipientX25519Secret: keys?.x25519Secret,
  });
  if (userId && keys) {
    try {
      const upgraded = await rewrapSplitKeyShareBToV2({ stored, wrapKey: keys });
      if (upgraded) {
        const bundle = readVaultBundle(userId);
        if (bundle) {
          writeVaultBundle(
            { ...bundle, device_share_b64: bytesToBase64(upgraded) },
            userId,
          );
        }
        wipeBytes(upgraded);
      }
    } catch {
      /* Unlock still uses the opened share when lazy rewrap cannot run. */
    }
  }
  return opened;
}
