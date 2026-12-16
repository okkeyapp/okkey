import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  parseGenerateFirefoxUpdatesArgs,
  renderFirefoxUpdatesJson,
  sha256FileUpdateHash,
} from "./generate-firefox-updates-json.mjs";
import {
  assertFirefoxUpdatesJsonMatches,
  geckoIdentityFromManifest,
  parseVerifyFirefoxUpdatesArgs,
  verifyFirefoxUpdatesJsonAgainstXpi,
} from "./verify-firefox-updates-json.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * @param {Record<string, unknown>} manifest
 * @returns {string} path to temporary .xpi
 */
function writeTempXpi(manifest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "okkey-ff-xpi-"));
  const staging = path.join(dir, "src");
  fs.mkdirSync(staging);
  fs.writeFileSync(path.join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const xpiPath = path.join(dir, "addon.xpi");
  const zipped = spawnSync("zip", ["-q", "-r", xpiPath, "manifest.json"], {
    cwd: staging,
    encoding: "utf8",
  });
  if (zipped.status !== 0) {
    throw new Error(`zip failed: ${zipped.stderr || zipped.status}`);
  }
  return xpiPath;
}

test("renderFirefoxUpdatesJson includes update_hash when provided", () => {
  const hash = `sha256:${"ab".repeat(32)}`;
  const json = JSON.parse(
    renderFirefoxUpdatesJson({
      addonId: "extension-selfhost@okkey.io",
      version: "9.9.9.9",
      xpiUrl: "https://extensions.example.com/okkey.xpi",
      updateHash: hash,
    }),
  );
  assert.equal(json.addons["extension-selfhost@okkey.io"].updates[0].update_hash, hash);
});

test("parseGenerateFirefoxUpdatesArgs hashes --xpi when --hash omitted", () => {
  const payload = Buffer.from("signed-xpi-bytes");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "okkey-ff-gen-"));
  const xpiPath = path.join(dir, "a.xpi");
  fs.writeFileSync(xpiPath, payload);
  try {
    const parsed = parseGenerateFirefoxUpdatesArgs([
      "--id",
      "extension-selfhost@okkey.io",
      "--version",
      "1.0.0.1",
      "--xpi-url",
      "https://extensions.example.com/okkey.xpi",
      "--out",
      path.join(dir, "updates.json"),
      "--xpi",
      xpiPath,
    ]);
    assert.equal(parsed.updateHash, `sha256:${crypto.createHash("sha256").update(payload).digest("hex")}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("verifyFirefoxUpdatesJsonAgainstXpi accepts matching updates.json", () => {
  const manifest = {
    manifest_version: 3,
    version: "2.3.4.5",
    name: "Okkey Selfhost",
    browser_specific_settings: {
      gecko: {
        id: "extension-selfhost@okkey.io",
        update_url: "https://extensions.example.com/updates.json",
      },
    },
  };
  const xpiPath = writeTempXpi(manifest);
  const dir = path.dirname(xpiPath);
  try {
    const updateHash = sha256FileUpdateHash(xpiPath);
    const xpiUrl = "https://extensions.example.com/okkey-2.3.4.5.xpi";
    const updatesPath = path.join(dir, "updates.json");
    fs.writeFileSync(
      updatesPath,
      renderFirefoxUpdatesJson({
        addonId: "extension-selfhost@okkey.io",
        version: "2.3.4.5",
        xpiUrl,
        updateHash,
      }),
      "utf8",
    );
    const result = verifyFirefoxUpdatesJsonAgainstXpi({
      updatesPath,
      xpiPath,
      expectedAddonId: "extension-selfhost@okkey.io",
      expectedUpdateLink: xpiUrl,
    });
    assert.equal(result.version, "2.3.4.5");
    assert.equal(result.updateHash, updateHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("verifyFirefoxUpdatesJsonAgainstXpi rejects version or hash mismatch", () => {
  const manifest = {
    manifest_version: 3,
    version: "1.0.0.0",
    name: "Okkey Selfhost",
    browser_specific_settings: {
      gecko: { id: "extension-selfhost@okkey.io" },
    },
  };
  const xpiPath = writeTempXpi(manifest);
  const dir = path.dirname(xpiPath);
  try {
    const updatesPath = path.join(dir, "updates.json");
    fs.writeFileSync(
      updatesPath,
      renderFirefoxUpdatesJson({
        addonId: "extension-selfhost@okkey.io",
        version: "9.9.9.9",
        xpiUrl: "https://extensions.example.com/okkey.xpi",
        updateHash: `sha256:${"00".repeat(32)}`,
      }),
      "utf8",
    );
    assert.throws(
      () =>
        verifyFirefoxUpdatesJsonAgainstXpi({
          updatesPath,
          xpiPath,
        }),
      /version mismatch/u,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("geckoIdentityFromManifest and assertFirefoxUpdatesJsonMatches cover id checks", () => {
  const identity = geckoIdentityFromManifest({
    version: "1.2.3.4",
    browser_specific_settings: { gecko: { id: "extension-selfhost@okkey.io" } },
  });
  assert.deepEqual(identity, { addonId: "extension-selfhost@okkey.io", version: "1.2.3.4" });
  assert.throws(
    () =>
      assertFirefoxUpdatesJsonMatches({
        updatesJson: { addons: {} },
        addonId: "extension-selfhost@okkey.io",
        version: "1.0.0.0",
        updateHash: `sha256:${"ab".repeat(32)}`,
      }),
    /missing addons/u,
  );
});

test("parseVerifyFirefoxUpdatesArgs requires updates and xpi", () => {
  assert.throws(() => parseVerifyFirefoxUpdatesArgs([]), /Usage:/u);
  const parsed = parseVerifyFirefoxUpdatesArgs([
    "--updates",
    "u.json",
    "--xpi",
    "a.xpi",
    "--id",
    "extension-selfhost@okkey.io",
    "--xpi-url",
    "https://extensions.example.com/okkey.xpi",
  ]);
  assert.equal(parsed.expectedAddonId, "extension-selfhost@okkey.io");
  assert.equal(parsed.expectedUpdateLink, "https://extensions.example.com/okkey.xpi");
});

test("CLI generate + verify round-trip matches signed XPI metadata", () => {
  const manifest = {
    manifest_version: 3,
    version: "3.0.0.1",
    name: "Okkey Selfhost",
    browser_specific_settings: {
      gecko: { id: "extension-selfhost@okkey.io" },
    },
  };
  const xpiPath = writeTempXpi(manifest);
  const dir = path.dirname(xpiPath);
  const updatesPath = path.join(dir, "updates.json");
  const generateScript = path.join(HERE, "generate-firefox-updates-json.mjs");
  const verifyScript = path.join(HERE, "verify-firefox-updates-json.mjs");
  const xpiUrl = "https://extensions.example.com/okkey-3.0.0.1.xpi";
  try {
    const gen = spawnSync(
      process.execPath,
      [
        generateScript,
        "--id",
        "extension-selfhost@okkey.io",
        "--version",
        "3.0.0.1",
        "--xpi-url",
        xpiUrl,
        "--xpi",
        xpiPath,
        "--out",
        updatesPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(gen.status, 0, gen.stderr || gen.stdout);
    const verify = spawnSync(
      process.execPath,
      [
        verifyScript,
        "--updates",
        updatesPath,
        "--xpi",
        xpiPath,
        "--id",
        "extension-selfhost@okkey.io",
        "--xpi-url",
        xpiUrl,
      ],
      { encoding: "utf8" },
    );
    assert.equal(verify.status, 0, verify.stderr || verify.stdout);
    assert.match(verify.stdout, /OK updates\.json matches XPI/u);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
