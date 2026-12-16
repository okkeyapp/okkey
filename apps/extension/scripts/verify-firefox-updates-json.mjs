/**
 * Verify a Firefox updates.json matches a signed XPI (id, version, sha256).
 *
 * Usage:
 *   node scripts/verify-firefox-updates-json.mjs \
 *     --updates deploy/updates.json \
 *     --xpi deploy/okkey.xpi \
 *     --id extension-selfhost@okkey.io
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { sha256FileUpdateHash } from "./generate-firefox-updates-json.mjs";

/**
 * Read manifest.json from an XPI (ZIP) via the system `unzip` tool.
 * @param {string} xpiPath
 * @returns {Record<string, unknown>}
 */
export function readXpiManifest(xpiPath) {
  const resolved = path.resolve(xpiPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`XPI not found: ${resolved}`);
  }
  const result = spawnSync("unzip", ["-p", resolved, "manifest.json"], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `Failed to read manifest.json from XPI (is unzip installed?): ${result.stderr || result.status}`,
    );
  }
  const parsed = JSON.parse(result.stdout);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("XPI manifest.json is not an object");
  }
  return /** @type {Record<string, unknown>} */ (parsed);
}

/**
 * @param {Record<string, unknown>} manifest
 * @returns {{ addonId: string, version: string }}
 */
export function geckoIdentityFromManifest(manifest) {
  const version = typeof manifest.version === "string" ? manifest.version.trim() : "";
  if (!version) {
    throw new Error("XPI manifest is missing version");
  }
  const bss = manifest.browser_specific_settings;
  if (!bss || typeof bss !== "object") {
    throw new Error("XPI manifest is missing browser_specific_settings");
  }
  const gecko = /** @type {Record<string, unknown>} */ (bss).gecko;
  if (!gecko || typeof gecko !== "object") {
    throw new Error("XPI manifest is missing browser_specific_settings.gecko");
  }
  const addonId = typeof /** @type {Record<string, unknown>} */ (gecko).id === "string"
    ? String(/** @type {Record<string, unknown>} */ (gecko).id).trim()
    : "";
  if (!addonId.includes("@")) {
    throw new Error(`XPI gecko.id is missing or invalid: ${JSON.stringify(addonId)}`);
  }
  return { addonId, version };
}

/**
 * @param {object} input
 * @param {unknown} input.updatesJson
 * @param {string} input.addonId
 * @param {string} input.version
 * @param {string} input.updateHash
 * @param {string} [input.updateLink]
 */
export function assertFirefoxUpdatesJsonMatches(input) {
  const root = input.updatesJson;
  if (!root || typeof root !== "object") {
    throw new Error("updates.json root must be an object");
  }
  const addons = /** @type {Record<string, unknown>} */ (root).addons;
  if (!addons || typeof addons !== "object") {
    throw new Error("updates.json missing addons");
  }
  const addon = /** @type {Record<string, unknown>} */ (addons)[input.addonId];
  if (!addon || typeof addon !== "object") {
    throw new Error(`updates.json missing addons[${JSON.stringify(input.addonId)}]`);
  }
  const updates = /** @type {Record<string, unknown>} */ (addon).updates;
  if (!Array.isArray(updates) || updates.length < 1) {
    throw new Error("updates.json updates array is empty");
  }
  const entry = updates[0];
  if (!entry || typeof entry !== "object") {
    throw new Error("updates.json first update entry is invalid");
  }
  const record = /** @type {Record<string, unknown>} */ (entry);
  if (record.version !== input.version) {
    throw new Error(
      `updates.json version mismatch: expected ${input.version}, got ${JSON.stringify(record.version)}`,
    );
  }
  if (typeof record.update_link !== "string" || !/^https?:\/\//iu.test(record.update_link)) {
    throw new Error("updates.json update_link must be an http(s) URL");
  }
  if (input.updateLink && record.update_link !== input.updateLink) {
    throw new Error(
      `updates.json update_link mismatch: expected ${input.updateLink}, got ${record.update_link}`,
    );
  }
  if (record.update_hash !== input.updateHash) {
    throw new Error(
      `updates.json update_hash mismatch: expected ${input.updateHash}, got ${JSON.stringify(record.update_hash)}`,
    );
  }
  return {
    addonId: input.addonId,
    version: input.version,
    updateHash: input.updateHash,
    updateLink: record.update_link,
  };
}

/**
 * @param {object} input
 * @param {string} input.updatesPath
 * @param {string} input.xpiPath
 * @param {string} [input.expectedAddonId]
 * @param {string} [input.expectedUpdateLink]
 */
export function verifyFirefoxUpdatesJsonAgainstXpi(input) {
  const manifest = readXpiManifest(input.xpiPath);
  const { addonId, version } = geckoIdentityFromManifest(manifest);
  if (input.expectedAddonId && input.expectedAddonId !== addonId) {
    throw new Error(
      `XPI gecko.id mismatch: expected ${input.expectedAddonId}, got ${addonId}`,
    );
  }
  const updateHash = sha256FileUpdateHash(input.xpiPath);
  const updatesJson = JSON.parse(fs.readFileSync(input.updatesPath, "utf8"));
  return assertFirefoxUpdatesJsonMatches({
    updatesJson,
    addonId,
    version,
    updateHash,
    updateLink: input.expectedUpdateLink,
  });
}

/**
 * @param {string[]} argv
 */
export function parseVerifyFirefoxUpdatesArgs(argv) {
  let updatesPath = "";
  let xpiPath = "";
  let expectedAddonId = "";
  let expectedUpdateLink = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--updates") updatesPath = argv[++i] ?? "";
    else if (arg === "--xpi") xpiPath = argv[++i] ?? "";
    else if (arg === "--id") expectedAddonId = argv[++i] ?? "";
    else if (arg === "--xpi-url") expectedUpdateLink = argv[++i] ?? "";
  }
  if (!updatesPath.trim() || !xpiPath.trim()) {
    throw new Error(
      "Usage: node scripts/verify-firefox-updates-json.mjs --updates <updates.json> --xpi <file.xpi> [--id <addonId>] [--xpi-url <url>]",
    );
  }
  return {
    updatesPath: updatesPath.trim(),
    xpiPath: xpiPath.trim(),
    expectedAddonId: expectedAddonId.trim() || undefined,
    expectedUpdateLink: expectedUpdateLink.trim() || undefined,
  };
}

function main(argv = process.argv.slice(2)) {
  const args = parseVerifyFirefoxUpdatesArgs(argv);
  const result = verifyFirefoxUpdatesJsonAgainstXpi(args);
  process.stdout.write(
    `OK updates.json matches XPI id=${result.addonId} version=${result.version} hash=${result.updateHash}\n`,
  );
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  try {
    main();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
