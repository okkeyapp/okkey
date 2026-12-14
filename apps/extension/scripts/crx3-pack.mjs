/**
 * Pack a Chromium extension directory into a signed CRX3 using an external PEM key.
 *
 * Requires OKKEY_EXTENSION_CRX_KEY_PATH (or --key). Never generates or commits keys.
 *
 * Usage:
 *   OKKEY_EXTENSION_CRX_KEY_PATH=/secure/key.pem \
 *     node scripts/crx3-pack.mjs --dir output/chrome-mv3 --out deploy/okkey.crx
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  CRX_KEY_PATH_ENV,
  extensionIdFromPem,
  publicKeyDerFromPem,
} from "./extension-id.mjs";

const CRX_MAGIC = Buffer.from("Cr24");
const CRX_VERSION = Buffer.from([3, 0, 0, 0]);

/**
 * Minimal protobuf writers (CrxFileHeader / SignedData / AsymmetricKeyProof).
 * @param {number} fieldNumber
 * @param {Buffer} value
 */
function protoBytesField(fieldNumber, value) {
  const tag = Buffer.from([(fieldNumber << 3) | 2]);
  const len = writeVarint(value.length);
  return Buffer.concat([tag, len, value]);
}

/** @param {number} value */
function writeVarint(value) {
  const bytes = [];
  let n = value >>> 0;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

/**
 * @param {Buffer} publicKeyDer
 * @param {Buffer} signature
 * @param {Buffer} signedHeaderData
 */
function buildCrxFileHeader(publicKeyDer, signature, signedHeaderData) {
  // AsymmetricKeyProof { public_key=1, signature=2 }
  const proof = Buffer.concat([
    protoBytesField(1, publicKeyDer),
    protoBytesField(2, signature),
  ]);
  // CrxFileHeader { sha256_with_rsa=2, signed_header_data=10000 }
  return Buffer.concat([
    protoBytesField(2, proof),
    protoBytesField(10000, signedHeaderData),
  ]);
}

/**
 * SignedData { crx_id = 1 } where crx_id is the first 16 bytes of sha256(SPKI).
 * @param {Buffer} publicKeyDer
 */
function buildSignedHeaderData(publicKeyDer) {
  const crxId = crypto.createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
  return protoBytesField(1, crxId);
}

/**
 * Zip an extension directory with the system `zip` tool (store + deflate).
 * @param {string} extensionDir
 * @param {string} zipPath
 */
export function zipExtensionDirectory(extensionDir, zipPath) {
  const absDir = path.resolve(extensionDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Extension directory not found: ${absDir}`);
  }
  const manifestPath = path.join(absDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest.json missing in ${absDir}`);
  }
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }
  const result = spawnSync("zip", ["-qr", "-X", zipPath, "."], {
    cwd: absDir,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `zip failed (is the zip CLI installed?): ${result.stderr || result.stdout || result.status}`,
    );
  }
}

/**
 * @param {object} input
 * @param {string} input.extensionDir
 * @param {string} input.keyPath
 * @param {string} input.outPath
 */
export function packCrx3(input) {
  const keyPath = path.resolve(input.keyPath);
  if (!fs.existsSync(keyPath)) {
    throw new Error(
      `CRX key not found at ${keyPath}. Set ${CRX_KEY_PATH_ENV} to a PEM outside git.`,
    );
  }
  const pem = fs.readFileSync(keyPath, "utf8");
  const privateKey = crypto.createPrivateKey(pem);
  const publicKeyDer = publicKeyDerFromPem(pem);
  const extensionId = extensionIdFromPem(pem);

  const zipPath = `${input.outPath}.zip.tmp`;
  try {
    zipExtensionDirectory(input.extensionDir, zipPath);
    const zipBytes = fs.readFileSync(zipPath);
    const signedHeaderData = buildSignedHeaderData(publicKeyDer);
    // Signature is over signed_header_data only (CRX3).
    const signature = crypto.sign("sha256", signedHeaderData, privateKey);
    const header = buildCrxFileHeader(publicKeyDer, signature, signedHeaderData);
    const headerSize = Buffer.alloc(4);
    headerSize.writeUInt32LE(header.length, 0);
    const crx = Buffer.concat([CRX_MAGIC, CRX_VERSION, headerSize, header, zipBytes]);
    fs.mkdirSync(path.dirname(path.resolve(input.outPath)), { recursive: true });
    fs.writeFileSync(input.outPath, crx);
  } finally {
    if (fs.existsSync(zipPath)) {
      fs.unlinkSync(zipPath);
    }
  }
  return { extensionId, outPath: path.resolve(input.outPath) };
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 */
export function parsePackCrxArgs(argv, env = process.env) {
  let extensionDir = "";
  let outPath = "";
  let keyPath = env[CRX_KEY_PATH_ENV] ?? "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dir" || arg === "-d") {
      extensionDir = argv[++i] ?? "";
      continue;
    }
    if (arg === "--out" || arg === "-o") {
      outPath = argv[++i] ?? "";
      continue;
    }
    if (arg === "--key" || arg === "-k") {
      keyPath = argv[++i] ?? "";
      continue;
    }
  }
  if (!extensionDir.trim() || !outPath.trim()) {
    throw new Error("Usage: node scripts/crx3-pack.mjs --dir <extensionDir> --out <file.crx> [--key <pem>]");
  }
  if (!keyPath.trim()) {
    throw new Error(
      `Missing CRX key. Pass --key <pem> or set ${CRX_KEY_PATH_ENV}. Do not generate keys into the repo.`,
    );
  }
  return {
    extensionDir: extensionDir.trim(),
    outPath: outPath.trim(),
    keyPath: keyPath.trim(),
  };
}

function main(argv = process.argv.slice(2)) {
  const args = parsePackCrxArgs(argv);
  const result = packCrx3(args);
  process.stdout.write(`Packed CRX3 id=${result.extensionId} path=${result.outPath}\n`);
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
