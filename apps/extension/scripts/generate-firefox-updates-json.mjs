/**
 * Generate a Firefox self-distribution updates.json template.
 * Signing is performed by the vendor via AMO unlisted; this only emits the
 * update manifest that points at the signed XPI URL after signing.
 *
 * Usage:
 *   node scripts/generate-firefox-updates-json.mjs \
 *     --id extension-selfhost@okkey.io \
 *     --version 1.0.0.0 \
 *     --xpi-url https://extensions.example.com/okkey.xpi \
 *     --out deploy/updates.json
 */

import fs from "node:fs";
import path from "node:path";

/**
 * @param {object} input
 * @param {string} input.addonId
 * @param {string} input.version
 * @param {string} input.xpiUrl
 */
export function renderFirefoxUpdatesJson(input) {
  const addonId = input.addonId.trim();
  const version = input.version.trim();
  const xpiUrl = input.xpiUrl.trim();
  if (!addonId.includes("@")) {
    throw new Error(`Firefox add-on id must look like name@domain: ${addonId}`);
  }
  if (!version) {
    throw new Error("version is required");
  }
  if (!/^https?:\/\//iu.test(xpiUrl)) {
    throw new Error(`xpi-url must be an http(s) URL: ${xpiUrl}`);
  }
  return `${JSON.stringify(
    {
      addons: {
        [addonId]: {
          updates: [
            {
              version,
              update_link: xpiUrl,
            },
          ],
        },
      },
    },
    null,
    2,
  )}\n`;
}

/**
 * @param {string[]} argv
 */
export function parseGenerateFirefoxUpdatesArgs(argv) {
  let addonId = "";
  let version = "";
  let xpiUrl = "";
  let outPath = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--id") addonId = argv[++i] ?? "";
    else if (arg === "--version") version = argv[++i] ?? "";
    else if (arg === "--xpi-url") xpiUrl = argv[++i] ?? "";
    else if (arg === "--out") outPath = argv[++i] ?? "";
  }
  if (!addonId || !version || !xpiUrl || !outPath) {
    throw new Error(
      "Usage: node scripts/generate-firefox-updates-json.mjs --id <id> --version <ver> --xpi-url <url> --out <file>",
    );
  }
  return { addonId, version, xpiUrl, outPath };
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
