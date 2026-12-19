import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  buildRegistrationCryptoArtifacts,
  classifySplitKeyShareBWire,
  deviceBindWrapSign,
  encodeSplitKeyShareBFrame,
  generateSplitKeyShareWrapKey,
  initCrypto,
  openStoredSplitKeyShareB,
  reconstructVaultKeyWithMasterPassword,
  rewrapSplitKeyShareBToV2,
  splitKeyShareBFrameVersion,
  splitKeyShareBWrapPublicKeys,
  wrapSplitKeyShareB,
} from "../dist/index.js";
import { createPublicKey, verify as verifyEd25519 } from "node:crypto";

const wasmBytes = await readFile(
  new URL("../dist/okkey_crypto_engine_bg.wasm", import.meta.url),
);
await initCrypto({ module_or_path: wasmBytes });

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

test("share B v2 frame round-trips with dedicated X25519 wrap key", async () => {
  const password = new TextEncoder().encode("share-b-v2-wrap-password");
  const material = await buildRegistrationCryptoArtifacts(password);

  assert.equal(material.deviceShare.length, 32);
  assert.equal(classifySplitKeyShareBWire(material.deviceShare), "legacy");
  assert.equal(classifySplitKeyShareBWire(material.wrappedDeviceShare), "hybrid");
  assert.equal(splitKeyShareBFrameVersion(material.wrappedDeviceShare), 2);
  assert.ok(material.shareWrap.x25519Secret.length === 32);
  assert.ok(material.shareWrap.x25519PublicKey.length === 32);

  const pubs = splitKeyShareBWrapPublicKeys(material.wrappedDeviceShare);
  assert.equal(pubs?.frameVersion, 2);
  assert.deepEqual(pubs?.ed25519PublicKey, material.shareWrap.ed25519PublicKey);
  assert.deepEqual(pubs?.x25519PublicKey, material.shareWrap.x25519PublicKey);

  const opened = await openStoredSplitKeyShareB({
    stored: material.wrappedDeviceShare,
    recipientEd25519Seed: material.shareWrap.ed25519Seed,
    recipientMlkemDecapsulationKey: material.shareWrap.mlkemDecapsulationKey,
    recipientX25519Secret: material.shareWrap.x25519Secret,
  });
  assert.deepEqual(opened, material.deviceShare);

  const legacy = await openStoredSplitKeyShareB({ stored: material.deviceShare });
  assert.deepEqual(legacy, material.deviceShare);

  const recovered = await reconstructVaultKeyWithMasterPassword({
    masterPasswordUtf8: password,
    serverKeyShare: material.serverKeyShare,
    deviceShare: opened,
    passwordKdfSalt: material.passwordKdfSalt,
    passwordKdfParamsVersion: material.passwordKdfParamsVersion,
  });
  assert.deepEqual(recovered, material.vaultKey);
});

test("share B v1 legacy frame still opens via Ed25519 conversion", async () => {
  const wrap = await generateSplitKeyShareWrapKey();
  const share = new Uint8Array(32).fill(9);
  const v1 = await wrapSplitKeyShareB({
    share,
    recipientEd25519PublicKey: wrap.ed25519PublicKey,
    recipientMlkemEncapsulationKey: wrap.mlkemEncapsulationKey,
  });
  assert.equal(splitKeyShareBFrameVersion(v1), 1);
  assert.equal(splitKeyShareBWrapPublicKeys(v1)?.frameVersion, 1);
  assert.equal(splitKeyShareBWrapPublicKeys(v1)?.x25519PublicKey, undefined);

  const opened = await openStoredSplitKeyShareB({
    stored: v1,
    recipientEd25519Seed: wrap.ed25519Seed,
    recipientMlkemDecapsulationKey: wrap.mlkemDecapsulationKey,
  });
  assert.deepEqual(opened, share);

  // v1 still opens with Ed25519 conversion even when an X25519 secret is supplied.
  const openedWithX = await openStoredSplitKeyShareB({
    stored: v1,
    recipientEd25519Seed: wrap.ed25519Seed,
    recipientMlkemDecapsulationKey: wrap.mlkemDecapsulationKey,
    recipientX25519Secret: wrap.x25519Secret,
  });
  assert.deepEqual(openedWithX, share);
});

test("rewrap upgrades a v1 frame to v2 without changing plaintext", async () => {
  const wrap = await generateSplitKeyShareWrapKey();
  const share = new Uint8Array(32).fill(11);
  const v1 = await wrapSplitKeyShareB({
    share,
    recipientEd25519PublicKey: wrap.ed25519PublicKey,
    recipientMlkemEncapsulationKey: wrap.mlkemEncapsulationKey,
  });
  assert.equal(splitKeyShareBFrameVersion(v1), 1);

  const v2 = await rewrapSplitKeyShareBToV2({ stored: v1, wrapKey: wrap });
  assert.ok(v2);
  assert.equal(splitKeyShareBFrameVersion(v2), 2);
  const pubs = splitKeyShareBWrapPublicKeys(v2);
  assert.deepEqual(pubs?.x25519PublicKey, wrap.x25519PublicKey);

  const opened = await openStoredSplitKeyShareB({
    stored: v2,
    recipientEd25519Seed: wrap.ed25519Seed,
    recipientMlkemDecapsulationKey: wrap.mlkemDecapsulationKey,
    recipientX25519Secret: wrap.x25519Secret,
  });
  assert.deepEqual(opened, share);

  assert.equal(await rewrapSplitKeyShareBToV2({ stored: v2, wrapKey: wrap }), null);
});

test("bind-challenge signature with wrap Ed25519 still verifies against frame public key", async () => {
  const wrap = await generateSplitKeyShareWrapKey();
  const share = new Uint8Array(32).fill(13);
  const framed = await wrapSplitKeyShareB({
    share,
    recipientEd25519PublicKey: wrap.ed25519PublicKey,
    recipientMlkemEncapsulationKey: wrap.mlkemEncapsulationKey,
    recipientX25519PublicKey: wrap.x25519PublicKey,
  });
  const pubs = splitKeyShareBWrapPublicKeys(framed);
  assert.ok(pubs);

  const message = new TextEncoder().encode("okkey-device-bind-v1\nchallenge\ndevice\ntoken\nnonce");
  const signature = deviceBindWrapSign(wrap.ed25519Seed, message);
  const spki = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(pubs.ed25519PublicKey)]);
  const key = createPublicKey({ key: spki, format: "der", type: "spki" });
  assert.equal(verifyEd25519(null, Buffer.from(message), key, Buffer.from(signature)), true);
});

test("malformed share B frames are rejected", async () => {
  assert.equal(classifySplitKeyShareBWire(new Uint8Array(16)), null);
  assert.equal(splitKeyShareBFrameVersion(new Uint8Array(64)), null);

  const wrap = await generateSplitKeyShareWrapKey();
  const share = new Uint8Array(32).fill(15);
  const good = await wrapSplitKeyShareB({
    share,
    recipientEd25519PublicKey: wrap.ed25519PublicKey,
    recipientMlkemEncapsulationKey: wrap.mlkemEncapsulationKey,
    recipientX25519PublicKey: wrap.x25519PublicKey,
  });
  const truncated = good.slice(0, 40);
  assert.equal(classifySplitKeyShareBWire(truncated), null);
  await assert.rejects(
    () =>
      openStoredSplitKeyShareB({
        stored: truncated,
        recipientEd25519Seed: wrap.ed25519Seed,
        recipientMlkemDecapsulationKey: wrap.mlkemDecapsulationKey,
        recipientX25519Secret: wrap.x25519Secret,
      }),
    /invalid stored split-key share B/,
  );

  const badVersion = good.slice();
  badVersion[4] = 9;
  assert.equal(splitKeyShareBFrameVersion(badVersion), null);
  await assert.rejects(
    () =>
      openStoredSplitKeyShareB({
        stored: badVersion,
        recipientEd25519Seed: wrap.ed25519Seed,
        recipientMlkemDecapsulationKey: wrap.mlkemDecapsulationKey,
        recipientX25519Secret: wrap.x25519Secret,
      }),
    /invalid stored split-key share B/,
  );

  assert.throws(
    () =>
      encodeSplitKeyShareBFrame({
        ed25519PublicKey: new Uint8Array(31),
        mlkemEncapsulationKey: new Uint8Array(1184),
        envelope: new Uint8Array(1148 + 16),
      }),
    /Ed25519 public key must be 32 bytes/,
  );
});

test("share B frame can be resealed to another device wrap key", async () => {
  const password = new TextEncoder().encode("share-b-reseal-password");
  const material = await buildRegistrationCryptoArtifacts(password);
  const next = await buildRegistrationCryptoArtifacts(new TextEncoder().encode("other-device"));
  const resealed = await wrapSplitKeyShareB({
    share: material.deviceShare,
    recipientEd25519PublicKey: next.shareWrap.ed25519PublicKey,
    recipientMlkemEncapsulationKey: next.shareWrap.mlkemEncapsulationKey,
    recipientX25519PublicKey: next.shareWrap.x25519PublicKey,
  });
  const pubs = splitKeyShareBWrapPublicKeys(resealed);
  assert.deepEqual(pubs?.ed25519PublicKey, next.shareWrap.ed25519PublicKey);
  assert.deepEqual(pubs?.x25519PublicKey, next.shareWrap.x25519PublicKey);
  const opened = await openStoredSplitKeyShareB({
    stored: resealed,
    recipientEd25519Seed: next.shareWrap.ed25519Seed,
    recipientMlkemDecapsulationKey: next.shareWrap.mlkemDecapsulationKey,
    recipientX25519Secret: next.shareWrap.x25519Secret,
  });
  assert.deepEqual(opened, material.deviceShare);
  await assert.rejects(
    () =>
      openStoredSplitKeyShareB({
        stored: resealed,
        recipientEd25519Seed: material.shareWrap.ed25519Seed,
        recipientMlkemDecapsulationKey: material.shareWrap.mlkemDecapsulationKey,
        recipientX25519Secret: material.shareWrap.x25519Secret,
      }),
    /decrypt|DECRYPT|failed|aead/i,
  );
});
