/**
 * Lazy rewrap of legacy vault / workspace key wraps to dedicated X25519 mode.
 * Old wraps remain readable; upgrades are best-effort and never block open.
 */
import {
  vaultKeyWrapNeedsX25519Upgrade,
  workspaceKeyWrapNeedsX25519Upgrade,
  wrapVaultKeyForRecipient,
  wrapWorkspaceKeyForMember,
} from "@okkey/crypto";
import type { EncryptedBlobDto } from "@okkey/types";

import { base64ToBytes } from "./base64.js";

export type PublishedIdentityPubs = {
  userId: string;
  publicKey: string;
  publicPqKey: string;
  publicX25519Key: string;
  publicX25519KeySignature: string;
};

function hasVerifiedX25519(pubs: {
  publicX25519Key?: string | null;
  publicX25519KeySignature?: string | null;
}): boolean {
  return Boolean(pubs.publicX25519Key?.trim() && pubs.publicX25519KeySignature?.trim());
}

/** Build recipient pubs for self-rewrap when the server returned verified X25519 material. */
export function publishedIdentityPubsFromVaultKeyResponse(input: {
  userId: string;
  publicKey?: string;
  publicPqKey?: string | null;
  publicX25519Key?: string | null;
  publicX25519KeySignature?: string | null;
}): PublishedIdentityPubs | null {
  const publicKey = input.publicKey?.trim() ?? "";
  const publicPqKey = input.publicPqKey?.trim() ?? "";
  const publicX25519Key = input.publicX25519Key?.trim() ?? "";
  const publicX25519KeySignature = input.publicX25519KeySignature?.trim() ?? "";
  if (!publicKey || !publicPqKey || !publicX25519Key || !publicX25519KeySignature) {
    return null;
  }
  return {
    userId: input.userId,
    publicKey,
    publicPqKey,
    publicX25519Key,
    publicX25519KeySignature,
  };
}

export async function upgradeVaultKeyWrapToX25519IfNeeded(input: {
  encryptedVaultKey: EncryptedBlobDto;
  vaultKeyPlaintext: Uint8Array;
  identity: {
    ed25519SecretKey: Uint8Array;
    x25519SecretKey?: Uint8Array | null;
  };
  pubs: PublishedIdentityPubs | null;
  replace: (upgraded: EncryptedBlobDto) => Promise<void>;
}): Promise<boolean> {
  if (!input.identity.x25519SecretKey || input.identity.x25519SecretKey.length === 0) {
    return false;
  }
  if (!input.pubs || !hasVerifiedX25519(input.pubs)) {
    return false;
  }
  if (!vaultKeyWrapNeedsX25519Upgrade(input.encryptedVaultKey, true)) {
    return false;
  }
  const upgraded = await wrapVaultKeyForRecipient({
    vaultKey: input.vaultKeyPlaintext,
    recipientUserId: input.pubs.userId,
    senderPrivateKey: input.identity.ed25519SecretKey,
    recipientPublicKey: base64ToBytes(input.pubs.publicKey),
    recipientPqPublicKey: base64ToBytes(input.pubs.publicPqKey),
    recipientX25519PublicKey: base64ToBytes(input.pubs.publicX25519Key),
    recipientX25519PublicKeySignature: base64ToBytes(input.pubs.publicX25519KeySignature),
  });
  try {
    await input.replace(upgraded);
    return true;
  } catch {
    return false;
  }
}

export async function upgradeWorkspaceKeyWrapToX25519IfNeeded(input: {
  encryptedWorkspaceKey: EncryptedBlobDto;
  workspaceKeyPlaintext: Uint8Array;
  keyVersion: number;
  identity: {
    ed25519SecretKey: Uint8Array;
    x25519SecretKey?: Uint8Array | null;
  };
  pubs: PublishedIdentityPubs | null;
  replace: (upgraded: EncryptedBlobDto) => Promise<void>;
}): Promise<boolean> {
  if (!input.identity.x25519SecretKey || input.identity.x25519SecretKey.length === 0) {
    return false;
  }
  if (!input.pubs || !hasVerifiedX25519(input.pubs)) {
    return false;
  }
  if (!workspaceKeyWrapNeedsX25519Upgrade(input.encryptedWorkspaceKey, true)) {
    return false;
  }
  const upgraded = await wrapWorkspaceKeyForMember({
    workspaceKey: input.workspaceKeyPlaintext,
    keyVersion: input.keyVersion,
    recipientUserId: input.pubs.userId,
    recipientPublicKey: base64ToBytes(input.pubs.publicKey),
    recipientPqPublicKey: base64ToBytes(input.pubs.publicPqKey),
    recipientX25519PublicKey: base64ToBytes(input.pubs.publicX25519Key),
    recipientX25519PublicKeySignature: base64ToBytes(input.pubs.publicX25519KeySignature),
  });
  try {
    await input.replace(upgraded);
    return true;
  } catch {
    return false;
  }
}
