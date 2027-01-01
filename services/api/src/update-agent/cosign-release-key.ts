/**
 * Okkey release cosign public key used for keyed image-signature verification.
 * Must stay identical to OKKEY_COSIGN_RELEASE_PUBKEY in deploy/docker/install.sh.
 * The matching private key is never shipped in this repository.
 *
 * A single current public key is embedded. Update signing keys in this
 * repository also use one current public key with no previous-key slot, so
 * this module does not invent a separate cosign key-rotation ceremony.
 * A non-empty OKKEY_COSIGN_TRUSTED_PUBLIC_KEY overrides the embedded key.
 */
import { createPublicKey } from "node:crypto";

import { SystemUpdateError } from "../system-updates/errors.ts";
import { normalizePublicKey } from "../system-updates/package-format.ts";

export const COSIGN_TRUSTED_PUBLIC_KEY_ENV = "OKKEY_COSIGN_TRUSTED_PUBLIC_KEY";

export const OKKEY_COSIGN_RELEASE_PUBKEY = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE/osFaEVjKiGqZxbjplMMh6m6uTLg
DK4+lLmwfIbe5uPpIvTXufzuBoKDUhKwpPw8HTxsi0qglijmRwzxu3BBkw==
-----END PUBLIC KEY-----
`;

/** Key types `cosign verify --key` accepts from a PEM public key file. */
const COSIGN_PUBLIC_KEY_TYPES = new Set(["ec", "rsa", "ed25519"]);

/**
 * Resolve the trusted cosign public key (SPKI PEM) for keyed verification.
 * A non-empty OKKEY_COSIGN_TRUSTED_PUBLIC_KEY wins (PEM, or PEM with literal
 * `\n` line breaks); empty or unset uses the embedded release key.
 * Fail closed: a non-empty value that is not a valid public key throws
 * IMAGE_SIGNATURE_INVALID and never falls back to the embedded key.
 */
export function resolveTrustedCosignPublicKey(
  processEnv: NodeJS.ProcessEnv = process.env,
): string {
  const override = normalizePublicKey(processEnv[COSIGN_TRUSTED_PUBLIC_KEY_ENV] ?? "");
  const source = override ? COSIGN_TRUSTED_PUBLIC_KEY_ENV : "embedded release key";
  const pem = override || OKKEY_COSIGN_RELEASE_PUBKEY;
  try {
    const key = createPublicKey({ key: pem, format: "pem" });
    if (key.type !== "public" || !COSIGN_PUBLIC_KEY_TYPES.has(key.asymmetricKeyType ?? "")) {
      throw new Error("unsupported key type");
    }
    return key.export({ type: "spki", format: "pem" }).toString();
  } catch {
    throw new SystemUpdateError(
      400,
      "IMAGE_SIGNATURE_INVALID",
      `image signature verification failed: ${source} is not a valid cosign public key`,
    );
  }
}
