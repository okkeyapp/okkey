import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

import {
  buildRegistrationCryptoArtifacts,
  decryptVaultItemPayload,
  encryptVaultItemPayload,
  generateRecoverySecret,
  initCrypto,
  rebalanceServerShareForNewPassword,
  reconstructVaultKeyWithMasterPassword,
  registrationArtifactsToWire,
  unwrapVaultKeyWithRecoverySecret,
  wipeBytes,
  wrapVaultKeyWithRecoverySecret,
} from "../dist/index.js";

const wasmBytes = await readFile(new URL("../dist/okkey_crypto_engine_bg.wasm", import.meta.url));
await initCrypto({ module_or_path: wasmBytes });

/**
 * Registration → encrypt item → recovery unwrap → new master password → decrypt item.
 * Covers the documented recovery path where vault entries remain readable after a password reset.
 */
test("recovery key + master-password change still decrypts vault items", async () => {
  const originalPassword = new TextEncoder().encode("original-master-password-12");
  const material = await buildRegistrationCryptoArtifacts(originalPassword);
  const wire = registrationArtifactsToWire(material);

  const plaintext = new TextEncoder().encode(
    JSON.stringify({ title: "Bank", password: "s3cret-entry", notes: "keep after recovery" }),
  );
  const ciphertext = await encryptVaultItemPayload(material.vaultKey, plaintext, 2);

  const secret = await generateRecoverySecret();
  const secretBytes = new TextEncoder().encode(secret);
  const wrapped = await wrapVaultKeyWithRecoverySecret(material.vaultKey, secretBytes);
  wipeBytes(material.vaultKey);

  const recovered = await unwrapVaultKeyWithRecoverySecret(secretBytes, wrapped);
  const nextPassword = new TextEncoder().encode("replacement-master-password-12");
  const rebalanced = await rebalanceServerShareForNewPassword({
    newMasterPasswordUtf8: nextPassword,
    vaultKey: recovered,
    deviceShare: material.deviceShare,
    passwordKdfParamsVersion: wire.password_kdf_params_version,
  });

  const unlocked = await reconstructVaultKeyWithMasterPassword({
    masterPasswordUtf8: nextPassword,
    serverKeyShare: rebalanced.serverKeyShare,
    deviceShare: material.deviceShare,
    passwordKdfSalt: rebalanced.passwordKdfSalt,
    passwordKdfParamsVersion: rebalanced.passwordKdfParamsVersion,
  });
  assert.deepEqual(unlocked, recovered);

  const decrypted = await decryptVaultItemPayload(unlocked, ciphertext, 2);
  assert.deepEqual(decrypted, plaintext);

  const wrongVaultKey = await reconstructVaultKeyWithMasterPassword({
    masterPasswordUtf8: originalPassword,
    serverKeyShare: rebalanced.serverKeyShare,
    deviceShare: material.deviceShare,
    passwordKdfSalt: rebalanced.passwordKdfSalt,
    passwordKdfParamsVersion: rebalanced.passwordKdfParamsVersion,
  });
  await assert.rejects(() => decryptVaultItemPayload(wrongVaultKey, ciphertext, 2));

  wipeBytes(wrongVaultKey);
  wipeBytes(unlocked);
  wipeBytes(recovered);
  wipeBytes(rebalanced.passwordShareC);
  wipeBytes(rebalanced.serverKeyShare);
  wipeBytes(material.deviceShare);
  wipeBytes(material.serverKeyShare);
  wipeBytes(originalPassword);
  wipeBytes(nextPassword);
  wipeBytes(secretBytes);
});

test("wrong recovery secret cannot unwrap the vault key used for item decrypt", async () => {
  const password = new TextEncoder().encode("master-password-for-recovery-12");
  const material = await buildRegistrationCryptoArtifacts(password);
  const plaintext = new TextEncoder().encode("item-body");
  const ciphertext = await encryptVaultItemPayload(material.vaultKey, plaintext, 2);

  const secret = await generateRecoverySecret();
  const otherSecret = await generateRecoverySecret();
  assert.notEqual(secret, otherSecret);
  const secretBytes = new TextEncoder().encode(secret);
  const wrongSecret = new TextEncoder().encode(otherSecret);
  const wrapped = await wrapVaultKeyWithRecoverySecret(material.vaultKey, secretBytes);
  wipeBytes(material.vaultKey);

  await assert.rejects(() => unwrapVaultKeyWithRecoverySecret(wrongSecret, wrapped));
  await assert.rejects(() => decryptVaultItemPayload(new Uint8Array(32).fill(0), ciphertext, 2));

  wipeBytes(material.deviceShare);
  wipeBytes(material.serverKeyShare);
  wipeBytes(password);
  wipeBytes(secretBytes);
  wipeBytes(wrongSecret);
});
