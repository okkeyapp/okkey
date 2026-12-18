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
} from "../dist/index.js";

const wasmBytes = await readFile(
  new URL("../dist/okkey_crypto_engine_bg.wasm", import.meta.url),
);
await initCrypto({ module_or_path: wasmBytes });

function keys() {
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

test("hybrid KDF v2: encrypt emits kdf id 2 and round-trips", () => {
  const cfg = getHybridEnvelopeConfig();
  assert.equal(cfg.kdfId, 2);
  assert.equal(cfg.legacyKdfId, 1);
  assert.equal(isHybridKdfIdSupported(1), true);
  assert.equal(isHybridKdfIdSupported(2), true);
  assert.equal(isHybridKdfIdSupported(3), false);

  const k = keys();
  const aad = new TextEncoder().encode("kdf-v2-roundtrip");
  const plaintext = new TextEncoder().encode("payload-v2");
  const envelope = encryptHybrid(
    k.senderPrivateKey,
    k.recipientPublicKey,
    k.recipientPqPublicKey,
    aad,
    plaintext,
  );
  assert.equal(decodeHybridEnvelope(envelope).header.kdfId, 2);
  const opened = decryptHybrid(
    k.recipientPrivateKey,
    k.recipientPqPrivateKey,
    aad,
    envelope,
  );
  assert.deepEqual(opened, plaintext);
});

test("hybrid KDF v2: decrypt still opens legacy kdf id 1 envelopes", () => {
  const k = keys();
  const aad = new TextEncoder().encode("kdf-v1-compat");
  const plaintext = new TextEncoder().encode("payload-v1");
  const envelope = encryptHybridV1Kdf(
    k.senderPrivateKey,
    k.recipientPublicKey,
    k.recipientPqPublicKey,
    aad,
    plaintext,
  );
  assert.equal(decodeHybridEnvelope(envelope).header.kdfId, 1);
  const opened = decryptHybrid(
    k.recipientPrivateKey,
    k.recipientPqPrivateKey,
    aad,
    envelope,
  );
  assert.deepEqual(opened, plaintext);
});

test("hybrid KDF v2: rejects tampered epk, ct, aad, and wrong recipient keys", () => {
  const k = keys();
  const aad = new TextEncoder().encode("kdf-v2-bind");
  const plaintext = new TextEncoder().encode("bound");
  const envelope = encryptHybrid(
    k.senderPrivateKey,
    k.recipientPublicKey,
    k.recipientPqPublicKey,
    aad,
    plaintext,
  );

  const epkTampered = new Uint8Array(envelope);
  epkTampered[4] ^= 0x01;
  assert.throws(() =>
    decryptHybrid(k.recipientPrivateKey, k.recipientPqPrivateKey, aad, epkTampered),
  );

  const ctTampered = new Uint8Array(envelope);
  ctTampered[4 + 32] ^= 0x01;
  assert.throws(() =>
    decryptHybrid(k.recipientPrivateKey, k.recipientPqPrivateKey, aad, ctTampered),
  );

  assert.throws(() =>
    decryptHybrid(
      k.recipientPrivateKey,
      k.recipientPqPrivateKey,
      new TextEncoder().encode("wrong-aad"),
      envelope,
    ),
  );

  const other = keys();
  assert.throws(() =>
    decryptHybrid(other.recipientPrivateKey, k.recipientPqPrivateKey, aad, envelope),
  );
  assert.throws(() =>
    decryptHybrid(k.recipientPrivateKey, other.recipientPqPrivateKey, aad, envelope),
  );
});

test("hybrid KDF v2: deterministic SHA3-256 transcript vector", () => {
  const domain = Buffer.from("okkey-hybrid-v2-sha3-256-transcript");
  const ssMlkem = Buffer.alloc(32, 0x11);
  const ssX25519 = Buffer.alloc(32, 0x22);
  const epk = Buffer.alloc(32, 0x33);
  const pkX = Buffer.alloc(32, 0x44);
  const ct = Buffer.alloc(1088, 0x55);
  const pkM = Buffer.alloc(1184, 0x66);
  const aad = Buffer.from("okkey-hybrid-v2-kat-aad");
  const h = createHash("sha3-256");
  h.update(domain);
  h.update(ssMlkem);
  h.update(ssX25519);
  h.update(epk);
  h.update(pkX);
  h.update(ct);
  h.update(pkM);
  h.update(Buffer.from([(aad.length >>> 24) & 0xff, (aad.length >>> 16) & 0xff, (aad.length >>> 8) & 0xff, aad.length & 0xff]));
  h.update(aad);
  assert.equal(
    h.digest("hex"),
    "636bb200e0ae6a7db05c75326bc7f9c7fbada932c83163f9b460a78546dca262",
  );
});
