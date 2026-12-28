import type { IncomingMessage } from "node:http";
import { getHeader } from "../http.ts";

/** Clients branch on this code when the server requires a newer app build. */
export const CLIENT_UPGRADE_REQUIRED = "CLIENT_UPGRADE_REQUIRED";
export const CLIENT_UPGRADE_REQUIRED_STATUS = 426;
export const CLIENT_UPGRADE_REQUIRED_MESSAGE =
  "This Okkey app is out of date. Update the app and try again.";

export const CLIENT_CAPABILITY_HEADER = "x-okkey-client-capabilities";
/** Sent by clients that can read an ML-DSA-65 identity bundle. */
export const MLDSA_IDENTITY_CAPABILITY = "mldsa-identity-v2";
/** Sent by clients that can read a dedicated-X25519 identity bundle. */
export const X25519_IDENTITY_CAPABILITY = "x25519-identity-v3";

export const MLDSA_IDENTITY_BUNDLE_IDENTITY = "ed25519_mlkem768_mldsa65_v2";
export const MLDSA_IDENTITY_BUNDLE_META_VERSION = 3;
export const X25519_IDENTITY_BUNDLE_IDENTITY = "ed25519_mlkem768_mldsa65_x25519_v3";
export const X25519_IDENTITY_BUNDLE_META_VERSION = 4;

function parseClientCapabilities(req: IncomingMessage): Set<string> {
  const raw = getHeader(req, CLIENT_CAPABILITY_HEADER) ?? "";
  return new Set(
    raw
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean),
  );
}

export function requestSupportsMlDsaIdentity(req: IncomingMessage): boolean {
  return parseClientCapabilities(req).has(MLDSA_IDENTITY_CAPABILITY);
}

export function requestSupportsX25519Identity(req: IncomingMessage): boolean {
  return parseClientCapabilities(req).has(X25519_IDENTITY_CAPABILITY);
}

/** True when the stored identity blob needs a client that understands ML-DSA and/or X25519. */
export function identityBundleRequiresCurrentClient(meta: Record<string, unknown> | undefined): boolean {
  if (!meta) {
    return false;
  }
  if (
    meta.identity === MLDSA_IDENTITY_BUNDLE_IDENTITY ||
    meta.identity === X25519_IDENTITY_BUNDLE_IDENTITY
  ) {
    return true;
  }
  const version = meta.bundle_version;
  return typeof version === "number" && version >= MLDSA_IDENTITY_BUNDLE_META_VERSION;
}

/** True when the stored identity blob needs a client that understands X25519 v3. */
export function identityBundleRequiresX25519Client(meta: Record<string, unknown> | undefined): boolean {
  if (!meta) {
    return false;
  }
  if (meta.identity === X25519_IDENTITY_BUNDLE_IDENTITY) {
    return true;
  }
  const version = meta.bundle_version;
  return typeof version === "number" && version >= X25519_IDENTITY_BUNDLE_META_VERSION;
}
