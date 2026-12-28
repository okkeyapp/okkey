import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { initSync } from "@okkey/crypto-wasm";
import {
  buildRegistrationCryptoArtifacts,
  registrationArtifactsToWire,
  verifyX25519IdentityAttestation,
} from "@okkey/crypto";
import { describe, expect, it } from "vitest";

import { base64ToBytes } from "./base64";
import { buildRegistrationX25519Attestation } from "./registrationX25519Attestation";

const cryptoDist = join(dirname(fileURLToPath(import.meta.url)), "../../../../packages/crypto/dist");
initSync(readFileSync(join(cryptoDist, "okkey_crypto_engine_bg.wasm")));

describe("buildRegistrationX25519Attestation", () => {
  it("returns a snowflake user id and a signature that verifies against the account Ed25519 key", async () => {
    const material = await buildRegistrationCryptoArtifacts(
      new TextEncoder().encode("Vault-Master-Password-OK1!"),
    );
    const wire = registrationArtifactsToWire(material);

    const fields = await buildRegistrationX25519Attestation({
      vaultKey: material.vaultKey,
      encryptedPrivateKeyPayload: wire.encrypted_private_key.payload,
      userPublicX25519KeyB64: wire.user_public_x25519_key,
    });

    expect(fields).not.toBeNull();
    expect(fields!.user_id).toMatch(/^\d+$/);
    const ok = verifyX25519IdentityAttestation({
      userId: fields!.user_id,
      ed25519PublicKey: base64ToBytes(wire.user_public_key),
      x25519PublicKey: base64ToBytes(wire.user_public_x25519_key),
      signature: base64ToBytes(fields!.user_public_x25519_key_signature),
    });
    expect(ok).toBe(true);
  });

  it("does not verify for a different user id", async () => {
    const material = await buildRegistrationCryptoArtifacts(
      new TextEncoder().encode("Vault-Master-Password-OK1!"),
    );
    const wire = registrationArtifactsToWire(material);
    const fields = await buildRegistrationX25519Attestation({
      vaultKey: material.vaultKey,
      encryptedPrivateKeyPayload: wire.encrypted_private_key.payload,
      userPublicX25519KeyB64: wire.user_public_x25519_key,
    });
    const other = fields!.user_id === "1" ? "2" : "1";
    expect(
      verifyX25519IdentityAttestation({
        userId: other,
        ed25519PublicKey: base64ToBytes(wire.user_public_key),
        x25519PublicKey: base64ToBytes(wire.user_public_x25519_key),
        signature: base64ToBytes(fields!.user_public_x25519_key_signature),
      }),
    ).toBe(false);
  });

  it("returns null when the identity bundle cannot be decrypted", async () => {
    const fields = await buildRegistrationX25519Attestation({
      vaultKey: new Uint8Array(32),
      encryptedPrivateKeyPayload: "AAAA",
      userPublicX25519KeyB64: "AAAA",
    });
    expect(fields).toBeNull();
  });
});
