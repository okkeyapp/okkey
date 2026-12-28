import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import { initSync } from "@okkey/crypto-wasm";
import {
  buildRegistrationCryptoArtifacts,
  registrationArtifactsToWire,
} from "@okkey/crypto";
import type { X25519IdentityKeyUploadRequestDto } from "@okkey/types";

import { ensureX25519IdentityOnUnlock } from "../dist/x25519-identity-upgrade.js";
import type { StoredVaultBundle } from "../dist/vault-bundle.js";

const cryptoDist = join(dirname(fileURLToPath(import.meta.url)), "../../crypto/dist");
initSync(readFileSync(join(cryptoDist, "okkey_crypto_engine_bg.wasm")));

describe("ensureX25519IdentityOnUnlock", () => {
  it("publishes a signed X25519 identity key for a registration bundle", async () => {
    const material = await buildRegistrationCryptoArtifacts(
      new TextEncoder().encode("Vault-Master-Password-OK1!"),
    );
    const wire = registrationArtifactsToWire(material);
    const bundle: StoredVaultBundle = {
      encrypted_private_key: wire.encrypted_private_key,
      server_key_share_b64: wire.server_key_share,
      password_kdf_salt_b64: wire.password_kdf_salt,
      password_kdf_params_version: wire.password_kdf_params_version,
      device_share_b64: Buffer.from(material.deviceShare).toString("base64"),
    };

    let uploaded: X25519IdentityKeyUploadRequestDto | null = null;
    await ensureX25519IdentityOnUnlock({
      userId: "1000000000000000099",
      vaultKey: material.vaultKey,
      bundle,
      upload: async (body) => {
        uploaded = body;
      },
    });

    assert.ok(uploaded);
    assert.equal(typeof uploaded!.public_key, "string");
    assert.equal(typeof uploaded!.public_key_signature, "string");
    assert.equal(typeof uploaded!.signature, "string");
    assert.ok(uploaded!.encrypted_private_key);
  });
});
