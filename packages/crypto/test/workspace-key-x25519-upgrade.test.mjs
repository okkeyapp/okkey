import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  WORKSPACE_KEY_WRAP_ECC_MODE,
  WORKSPACE_KEY_WRAP_X25519_ECC_MODE,
  buildX25519IdentityAttestationMessage,
  ed25519Keypair,
  ed25519Sign,
  generatePQKeys,
  generateWorkspaceKey,
  initCrypto,
  unwrapWorkspaceKeyForSelf,
  workspaceKeyWrapNeedsX25519Upgrade,
  wrapWorkspaceKeyForMember,
  x25519Keypair,
} from "../dist/index.js";

const wasmBytes = await readFile(
  new URL("../dist/okkey_crypto_engine_bg.wasm", import.meta.url),
);
await initCrypto({ module_or_path: wasmBytes });

test("legacy workspace wrap stays readable and needs X25519 upgrade when attested", async () => {
  const workspaceKey = await generateWorkspaceKey();
  const recipientEd = ed25519Keypair();
  const pq = generatePQKeys();
  const wrapped = await wrapWorkspaceKeyForMember({
    workspaceKey,
    keyVersion: 1,
    recipientUserId: "1",
    recipientPublicKey: recipientEd.slice(32, 64),
    recipientPqPublicKey: pq.slice(2400),
  });
  assert.equal(wrapped.meta.ecc_mode, WORKSPACE_KEY_WRAP_ECC_MODE);
  const unwrapped = await unwrapWorkspaceKeyForSelf({
    encryptedWorkspaceKey: wrapped,
    recipientPrivateKey: recipientEd.slice(0, 32),
    recipientPqPrivateKey: pq.slice(0, 2400),
  });
  assert.deepEqual(unwrapped, workspaceKey);
  assert.equal(workspaceKeyWrapNeedsX25519Upgrade(wrapped, true), true);
  assert.equal(workspaceKeyWrapNeedsX25519Upgrade(wrapped, false), false);
});

test("dedicated workspace X25519 wrap does not need upgrade", async () => {
  const workspaceKey = await generateWorkspaceKey();
  const recipientEd = ed25519Keypair();
  const recipientEdSk = recipientEd.slice(0, 32);
  const xBoth = x25519Keypair();
  const xPk = xBoth.slice(32, 64);
  const userId = "1000000000000000003";
  const attestation = ed25519Sign(
    recipientEdSk,
    buildX25519IdentityAttestationMessage({ userId, x25519PublicKey: xPk }),
  );
  const pq = generatePQKeys();
  const wrapped = await wrapWorkspaceKeyForMember({
    workspaceKey,
    keyVersion: 2,
    recipientUserId: userId,
    recipientPublicKey: recipientEd.slice(32, 64),
    recipientPqPublicKey: pq.slice(2400),
    recipientX25519PublicKey: xPk,
    recipientX25519PublicKeySignature: attestation,
  });
  assert.equal(wrapped.meta.ecc_mode, WORKSPACE_KEY_WRAP_X25519_ECC_MODE);
  assert.equal(workspaceKeyWrapNeedsX25519Upgrade(wrapped, true), false);
});
