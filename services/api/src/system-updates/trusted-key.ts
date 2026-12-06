/**
 * Built-in Ed25519 SPKI public key used to verify signed core offline/update
 * packages. A non-empty OKKEY_UPDATE_TRUSTED_PUBLIC_KEY overrides this default;
 * empty or unset falls back here so new installs do not require the admin to
 * fill the env value.
 *
 * Pairs with the CI secret OKKEY_CORE_RELEASE_SIGNING_KEY (private key never
 * shipped in this repository).
 */
import { createHash, createPublicKey } from "node:crypto";

import { normalizePublicKey } from "./package-format.ts";

export const CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV = "OKKEY_UPDATE_TRUSTED_PUBLIC_KEY";

/**
 * Official core-release verification key (Ed25519 SubjectPublicKeyInfo PEM).
 * SHA-256 fingerprint of the SPKI DER: 1f76d178a93e9b29f0182dc7ced8785b71c814b984d112f3833956910df1fec6
 */
export const DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAqBKuIozSfnoC1M9L/9B0f6zr22nlANnFAyhPIZMZYQ4=
-----END PUBLIC KEY-----
`;

/** SHA-256 of the SPKI DER encoding of {@link DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY}. */
export const DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY_SHA256 =
  "1f76d178a93e9b29f0182dc7ced8785b71c814b984d112f3833956910df1fec6";

/**
 * Resolve the trusted core public key.
 * A non-empty env / argument value wins; empty or unset uses the built-in default.
 */
export function resolveTrustedCorePublicKey(
  raw: string | undefined = undefined,
): string {
  const normalized = normalizePublicKey(raw ?? "");
  if (normalized) {
    return normalized;
  }
  return normalizePublicKey(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY);
}

/**
 * SHA-256 hex digest of an Ed25519 SPKI public key (PEM or compact base64).
 */
export function fingerprintPublicKeyPem(publicKeyPem: string): string {
  const trusted = normalizePublicKey(publicKeyPem);
  if (!trusted) {
    throw new Error("public key PEM is empty");
  }
  const key = createPublicKey(trusted);
  const der = key.export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("hex");
}

/**
 * Assert the embedded default parses as Ed25519 SPKI and matches the published fingerprint.
 * Called from tests; safe to call at startup for a self-check.
 */
export function assertDefaultTrustedCorePublicKey(): void {
  const key = createPublicKey(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error(
      `default core update public key must be ed25519, got ${key.asymmetricKeyType ?? "unknown"}`,
    );
  }
  const fingerprint = fingerprintPublicKeyPem(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY);
  if (fingerprint !== DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY_SHA256) {
    throw new Error(
      `default core update public key fingerprint mismatch: got ${fingerprint}`,
    );
  }
}
