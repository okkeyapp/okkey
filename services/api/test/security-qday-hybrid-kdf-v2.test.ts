import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import {
  decodeHybridEnvelope,
  decryptHybrid,
  encryptHybrid,
  encryptHybridV1Kdf,
  generatePQKeys,
  getHybridEnvelopeConfig,
  initCrypto,
  isHybridKdfIdSupported,
  x25519Keypair,
} from "@okkey/crypto";

const wasmBytes = await readFile(
  new URL("../../../packages/crypto/dist/okkey_crypto_engine_bg.wasm", import.meta.url),
);
await initCrypto({ module_or_path: wasmBytes });

function freshKeys() {
  const recipient = x25519Keypair();
  const sender = x25519Keypair();
  const pq = generatePQKeys();
  return {
    recipientPrivateKey: recipient.slice(0, 32),
    recipientPublicKey: recipient.slice(32),
    senderPrivateKey: sender.slice(0, 32),
    recipientPqPrivateKey: pq.slice(0, 2400),
    recipientPqPublicKey: pq.slice(2400),
  };
}

test("security: hybrid envelope encrypt uses KDF v2 and decrypts", () => {
  const cfg = getHybridEnvelopeConfig();
  assert.equal(cfg.kdfId, 2);
  assert.equal(cfg.legacyKdfId, 1);
  assert.equal(isHybridKdfIdSupported(1), true);
  assert.equal(isHybridKdfIdSupported(2), true);

  const keys = freshKeys();
  const aad = new TextEncoder().encode("security-hybrid-kdf-v2");
  const plaintext = new TextEncoder().encode("security-payload");
  const envelope = encryptHybrid(
    keys.senderPrivateKey,
    keys.recipientPublicKey,
    keys.recipientPqPublicKey,
    aad,
    plaintext,
  );
  assert.equal(decodeHybridEnvelope(envelope).header.kdfId, 2);
  assert.deepEqual(
    decryptHybrid(keys.recipientPrivateKey, keys.recipientPqPrivateKey, aad, envelope),
    plaintext,
  );
});

test("security: hybrid envelope decrypt accepts legacy KDF v1", () => {
  const keys = freshKeys();
  const aad = new TextEncoder().encode("security-hybrid-kdf-v1");
  const plaintext = new TextEncoder().encode("legacy-payload");
  const envelope = encryptHybridV1Kdf(
    keys.senderPrivateKey,
    keys.recipientPublicKey,
    keys.recipientPqPublicKey,
    aad,
    plaintext,
  );
  assert.equal(decodeHybridEnvelope(envelope).header.kdfId, 1);
  assert.deepEqual(
    decryptHybrid(keys.recipientPrivateKey, keys.recipientPqPrivateKey, aad, envelope),
    plaintext,
  );
});

test("security: hybrid KDF v2 rejects tampered transcript fields", () => {
  const keys = freshKeys();
  const aad = new TextEncoder().encode("security-hybrid-bind");
  const plaintext = new TextEncoder().encode("bound-payload");
  const envelope = encryptHybrid(
    keys.senderPrivateKey,
    keys.recipientPublicKey,
    keys.recipientPqPublicKey,
    aad,
    plaintext,
  );

  const epkTampered = Uint8Array.from(envelope);
  epkTampered[4] ^= 0x01;
  assert.throws(() =>
    decryptHybrid(keys.recipientPrivateKey, keys.recipientPqPrivateKey, aad, epkTampered),
  );

  const ctTampered = Uint8Array.from(envelope);
  ctTampered[4 + 32] ^= 0x01;
  assert.throws(() =>
    decryptHybrid(keys.recipientPrivateKey, keys.recipientPqPrivateKey, aad, ctTampered),
  );

  assert.throws(() =>
    decryptHybrid(
      keys.recipientPrivateKey,
      keys.recipientPqPrivateKey,
      new TextEncoder().encode("wrong-aad"),
      envelope,
    ),
  );

  const other = freshKeys();
  assert.throws(() =>
    decryptHybrid(other.recipientPrivateKey, keys.recipientPqPrivateKey, aad, envelope),
  );
  assert.throws(() =>
    decryptHybrid(keys.recipientPrivateKey, other.recipientPqPrivateKey, aad, envelope),
  );
});

test("security: hybrid KDF v2 deterministic SHA3-256 transcript vector", () => {
  const domain = Buffer.from("okkey-hybrid-v2-sha3-256-transcript");
  const ssMlkem = Buffer.alloc(32, 0x11);
  const ssX25519 = Buffer.alloc(32, 0x22);
  const epk = Buffer.alloc(32, 0x33);
  const pkX = Buffer.alloc(32, 0x44);
  const ct = Buffer.alloc(1088, 0x55);
  const pkM = Buffer.alloc(1184, 0x66);
  const aad = Buffer.from("okkey-hybrid-v2-kat-aad");
  const digest = createHash("sha3-256")
    .update(domain)
    .update(ssMlkem)
    .update(ssX25519)
    .update(epk)
    .update(pkX)
    .update(ct)
    .update(pkM)
    .update(Buffer.from([0x00, 0x00, 0x00, aad.length]))
    .update(aad)
    .digest("hex");
  assert.equal(digest, "636bb200e0ae6a7db05c75326bc7f9c7fbada932c83163f9b460a78546dca262");
});
