/**
 * Generate a Chromium gupdate (Omaha) update.xml for a self-hosted CRX.
 *
 * Usage:
 *   node scripts/generate-update-xml.mjs \
 *     --id <extensionId> \
 *     --version 1.0.0.0 \
 *     --crx-url https://extensions.example.com/okkey.crx \
 *     --out deploy/update.xml
 */

import fs from "node:fs";
import path from "node:path";

/**
 * @param {object} input
 * @param {string} input.extensionId
 * @param {string} input.version
 * @param {string} input.crxUrl
 */
export function renderGupdateXml(input) {
  const id = input.extensionId.trim();
  const version = input.version.trim();
  const crxUrl = input.crxUrl.trim();
  if (!/^[a-p]{32}$/u.test(id)) {
    throw new Error(`Invalid Chromium extension id (expected 32 chars a–p): ${id}`);
  }
  if (!version) {
    throw new Error("version is required");
  }
  if (!/^https?:\/\//iu.test(crxUrl)) {
    throw new Error(`crx-url must be an http(s) URL: ${crxUrl}`);
  }
  // Namespace must stay on the http://www.google.com/update2/response URI
  // (parser hint; not fetched). Do not change to https.
  return `<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='${id}'>
    <updatecheck codebase='${escapeXmlAttr(crxUrl)}' version='${escapeXmlAttr(version)}' />
  </app>
</gupdate>
`;
}

/** @param {string} value */
function escapeXmlAttr(value) {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/'/gu, "&apos;")
    .replace(/"/gu, "&quot;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;");
}

/**
 * @param {string[]} argv
 */
export function parseGenerateUpdateXmlArgs(argv) {
  let extensionId = "";
  let version = "";
  let crxUrl = "";
  let outPath = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--id") extensionId = argv[++i] ?? "";
    else if (arg === "--version") version = argv[++i] ?? "";
    else if (arg === "--crx-url") crxUrl = argv[++i] ?? "";
    else if (arg === "--out") outPath = argv[++i] ?? "";
  }
  if (!extensionId || !version || !crxUrl || !outPath) {
    throw new Error(
      "Usage: node scripts/generate-update-xml.mjs --id <id> --version <ver> --crx-url <url> --out <file>",
    );
  }
  return { extensionId, version, crxUrl, outPath };
}

function main(argv = process.argv.slice(2)) {
  const args = parseGenerateUpdateXmlArgs(argv);
  const xml = renderGupdateXml(args);
  fs.mkdirSync(path.dirname(path.resolve(args.outPath)), { recursive: true });
  fs.writeFileSync(args.outPath, xml, "utf8");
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
