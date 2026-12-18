/**
 * Generate a Firefox self-distribution updates.json for a signed XPI.
 * Signing is performed by the vendor via AMO unlisted (`web-ext sign --channel unlisted`);
 * this emits the update manifest customers host next to the signed file.
 *
 * Usage:
 *   node scripts/generate-firefox-updates-json.mjs \
 *     --id extension-selfhost@okkey.io \
 *     --version 1.0.0.0 \
 *     --xpi-url https://extensions.example.com/okkey.xpi \
 *     --hash sha256:abcdef... \
 *     --out deploy/updates.json
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * @param {object} input
 * @param {string} input.addonId
 * @param {string} input.version
 * @param {string} input.xpiUrl
 * @param {string} [input.updateHash] sha256:<hex> (recommended)
 */
export function renderFirefoxUpdatesJson(input) {
  const addonId = input.addonId.trim();
  const version = input.version.trim();
  const xpiUrl = input.xpiUrl.trim();
  const updateHash = input.updateHash?.trim() || "";
  if (!addonId.includes("@")) {
    throw new Error(`Firefox add-on id must look like name@domain: ${addonId}`);
  }
  if (!version) {
    throw new Error("version is required");
  }
  if (!/^https?:\/\//iu.test(xpiUrl)) {
    throw new Error(`xpi-url must be an http(s) URL: ${xpiUrl}`);
  }
  if (updateHash && !/^sha256:[0-9a-f]{64}$/iu.test(updateHash)) {
    throw new Error(`update_hash must look like sha256:<64 hex chars>, got ${updateHash}`);
  }
  /** @type {{ version: string, update_link: string, update_hash?: string }} */
  const entry = {
    version,
    update_link: xpiUrl,
  };
  if (updateHash) {
    entry.update_hash = updateHash.toLowerCase();
  }
  return `${JSON.stringify(
    {
      addons: {
        [addonId]: {
          updates: [entry],
        },
      },
    },
    null,
    2,
  )}\n`;
}

/** @param {Buffer | string} data */
export function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** @param {string} filePath */
export function sha256FileHex(filePath) {
  return sha256Hex(fs.readFileSync(filePath));
}

/** @param {string} filePath */
export function sha256FileUpdateHash(filePath) {
  return `sha256:${sha256FileHex(filePath)}`;
}

/**
 * @param {string[]} argv
 */
export function parseGenerateFirefoxUpdatesArgs(argv) {
  let addonId = "";
  let version = "";
  let xpiUrl = "";
  let outPath = "";
  let updateHash = "";
  let xpiPath = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--id") addonId = argv[++i] ?? "";
    else if (arg === "--version") version = argv[++i] ?? "";
    else if (arg === "--xpi-url") xpiUrl = argv[++i] ?? "";
    else if (arg === "--out") outPath = argv[++i] ?? "";
    else if (arg === "--hash") updateHash = argv[++i] ?? "";
    else if (arg === "--xpi") xpiPath = argv[++i] ?? "";
  }
  if (xpiPath.trim() && !updateHash.trim()) {
    updateHash = sha256FileUpdateHash(path.resolve(xpiPath.trim()));
  }
  if (!addonId || !version || !xpiUrl || !outPath) {
    throw new Error(
      "Usage: node scripts/generate-firefox-updates-json.mjs --id <id> --version <ver> --xpi-url <url> --out <file> [--hash sha256:…] [--xpi <file.xpi>]",
    );
  }
  return { addonId, version, xpiUrl, outPath, updateHash: updateHash || undefined };
}

function main(argv = process.argv.slice(2)) {
  const args = parseGenerateFirefoxUpdatesArgs(argv);
  const json = renderFirefoxUpdatesJson(args);
  fs.mkdirSync(path.dirname(path.resolve(args.outPath)), { recursive: true });
  fs.writeFileSync(args.outPath, json, "utf8");
  process.stdout.write(`Wrote ${path.resolve(args.outPath)}\n`);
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
