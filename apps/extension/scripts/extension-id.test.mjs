import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  CRX_KEY_PATH_ENV,
  extensionIdFromKeyPath,
  extensionIdFromPem,
  parseExtensionIdArgs,
  publicKeyDerFromPem,
} from "./extension-id.mjs";
import { renderGupdateXml } from "./generate-update-xml.mjs";
import { renderFirefoxUpdatesJson } from "./generate-firefox-updates-json.mjs";
import { parsePackCrxArgs } from "./crx3-pack.mjs";

function makeTempPem() {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

test("extensionIdFromPem is stable 32-char a–p id and matches public key path", () => {
  const pem = makeTempPem();
  const id = extensionIdFromPem(pem);
  assert.match(id, /^[a-p]{32}$/u);
  const pub = crypto.createPublicKey(pem).export({ type: "spki", format: "pem" }).toString();
  assert.equal(extensionIdFromPem(pub), id);
  assert.ok(publicKeyDerFromPem(pem).length > 0);
});

test("extensionIdFromKeyPath reads PEM from disk", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "okkey-ext-id-"));
  const keyPath = path.join(dir, "key.pem");
  const pem = makeTempPem();
  fs.writeFileSync(keyPath, pem);
  try {
    assert.equal(extensionIdFromKeyPath(keyPath), extensionIdFromPem(pem));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseExtensionIdArgs requires key path and accepts env", () => {
  assert.throws(() => parseExtensionIdArgs([], {}), /Missing CRX key path/);
  const parsed = parseExtensionIdArgs([], { [CRX_KEY_PATH_ENV]: "/secure/key.pem" });
  assert.deepEqual(parsed, { keyPath: "/secure/key.pem" });
  assert.deepEqual(parseExtensionIdArgs(["--key", "/a.pem"], {}), { keyPath: "/a.pem" });
});

test("parsePackCrxArgs fails clearly without key", () => {
  assert.throws(
    () => parsePackCrxArgs(["--dir", "out", "--out", "a.crx"], {}),
    /Missing CRX key/,
  );
});

test("renderGupdateXml emits appid and matching version", () => {
  const id = "abcdefghijklmnopabcdefghijklmnop";
  const xml = renderGupdateXml({
    extensionId: id,
    version: "1.2.3.4",
    crxUrl: "https://extensions.example.com/okkey.crx",
  });
  assert.match(xml, /xmlns='http:\/\/www\.google\.com\/update2\/response'/u);
  assert.match(xml, new RegExp(`appid='${id}'`, "u"));
  assert.match(xml, /version='1\.2\.3\.4'/u);
  assert.match(xml, /codebase='https:\/\/extensions\.example\.com\/okkey\.crx'/u);
});

test("renderFirefoxUpdatesJson emits add-on updates template", () => {
  const json = JSON.parse(
    renderFirefoxUpdatesJson({
      addonId: "extension-selfhost@okkey.io",
      version: "1.2.3.4",
      xpiUrl: "https://extensions.example.com/okkey.xpi",
    }),
  );
  assert.equal(
    json.addons["extension-selfhost@okkey.io"].updates[0].update_link,
    "https://extensions.example.com/okkey.xpi",
  );
  assert.equal(json.addons["extension-selfhost@okkey.io"].updates[0].version, "1.2.3.4");
});
