import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { extensionIdFromPem } from "./extension-id.mjs";
import {
  buildCrx3SignedPayload,
  packCrx3,
  parseCrx3,
  protoBytesField,
  verifyCrx3Signature,
  writeVarint,
  zipExtensionDirectoryToBuffer,
} from "./crx3-pack.mjs";

function makeTempPem() {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

function writeMinimalExtension(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "Okkey CRX pack test",
      version: "1.0.0.0",
    }),
  );
  fs.writeFileSync(path.join(dir, "background.js"), "/* test */\n");
}

test("writeVarint encodes field 10000 tag as 0x82 0xF1 0x04", () => {
  const tagNumber = (10000 << 3) | 2;
  assert.equal(tagNumber, 80002);
  const encoded = writeVarint(tagNumber);
  assert.deepEqual([...encoded], [0x82, 0xf1, 0x04]);
});

test("protoBytesField uses varint tags for signed_header_data (field 10000)", () => {
  const payload = Buffer.from([0x0a, 0x10, ...Buffer.alloc(16)]);
  const field = protoBytesField(10000, payload);
  assert.deepEqual([...field.subarray(0, 3)], [0x82, 0xf1, 0x04]);
  // length varint for 18 bytes
  assert.equal(field[3], 18);
  assert.deepEqual([...field.subarray(4)], [...payload]);
});

test("packCrx3 round-trip: header, RSA signature, and crx_id match the key", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "okkey-crx3-"));
  const extDir = path.join(root, "ext");
  const keyPath = path.join(root, "key.pem");
  const outPath = path.join(root, "okkey.crx");
  try {
    writeMinimalExtension(extDir);
    const pem = makeTempPem();
    fs.writeFileSync(keyPath, pem);
    const expectedId = extensionIdFromPem(pem);

    const { extensionId } = packCrx3({ extensionDir: extDir, keyPath, outPath });
    assert.equal(extensionId, expectedId);

    const crxBytes = fs.readFileSync(outPath);
    const parsed = parseCrx3(crxBytes);
    assert.equal(parsed.magic, "Cr24");
    assert.equal(parsed.version, 3);
    assert.equal(parsed.headerSize, parsed.header.length);
    assert.ok(parsed.zipBytes.length > 0);
    assert.equal(parsed.zipBytes.subarray(0, 2).toString("binary"), "PK");

    const verified = verifyCrx3Signature(crxBytes);
    assert.equal(verified.ok, true);
    assert.equal(verified.extensionId, expectedId);

    // Wrong payload must not verify (guards against signing only signed_header_data).
    const publicKey = crypto.createPublicKey(pem);
    const badPayload = parsed.signedHeaderData;
    assert.equal(
      crypto.verify("sha256", badPayload, publicKey, parsed.signature),
      false,
    );
    const goodPayload = buildCrx3SignedPayload(parsed.signedHeaderData, parsed.zipBytes);
    assert.equal(
      crypto.verify("sha256", goodPayload, publicKey, parsed.signature),
      true,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("zipExtensionDirectoryToBuffer requires manifest.json and packs files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "okkey-zip-"));
  try {
    assert.throws(() => zipExtensionDirectoryToBuffer(root), /manifest\.json missing/);
    writeMinimalExtension(root);
    const zip = zipExtensionDirectoryToBuffer(root);
    assert.equal(zip.subarray(0, 2).toString("binary"), "PK");
    assert.match(zip.toString("binary"), /manifest\.json/);
    assert.match(zip.toString("binary"), /background\.js/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
