/**
 * Compute a Chromium extension ID from an RSA public or private key PEM.
 *
 * Algorithm (Chromium):
 * 1. Export the SubjectPublicKeyInfo (SPKI) DER of the RSA public key
 * 2. SHA-256 the DER bytes
 * 3. Take the first 16 bytes; map each nibble to a–p (0→a … 15→p)
 *
 * Usage:
 *   node scripts/extension-id.mjs --key /path/to/key.pem
 *   OKKEY_EXTENSION_CRX_KEY_PATH=/path/to/key.pem node scripts/extension-id.mjs
 *
 * The private signing key must live outside git (secret store). This script
 * never writes a key; it only reads the path you pass.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const CRX_KEY_PATH_ENV = "OKKEY_EXTENSION_CRX_KEY_PATH";

const NP_ALPHABET = "abcdefghijklmnop";

/**
 * @param {string} pemText
 * @returns {Buffer} SPKI DER
 */
export function publicKeyDerFromPem(pemText) {
  const trimmed = pemText.trim();
  if (!trimmed) {
    throw new Error("PEM key is empty");
  }
  let keyObject;
  try {
    if (/BEGIN\s+(RSA\s+)?PRIVATE KEY/iu.test(trimmed) || /BEGIN\s+ENCRYPTED PRIVATE KEY/iu.test(trimmed)) {
      keyObject = crypto.createPublicKey(crypto.createPrivateKey(trimmed));
    } else {
      keyObject = crypto.createPublicKey(trimmed);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse PEM key: ${message}`);
  }
  const der = keyObject.export({ type: "spki", format: "der" });
  if (!Buffer.isBuffer(der) || der.length === 0) {
    throw new Error("Failed to export SPKI DER from PEM key");
  }
  return der;
}

/**
 * @param {Buffer} publicKeyDer
 * @returns {string} 32-char extension id (a–p)
 */
export function extensionIdFromPublicKeyDer(publicKeyDer) {
  const hash = crypto.createHash("sha256").update(publicKeyDer).digest();
  let id = "";
  for (let i = 0; i < 16; i += 1) {
    const byte = hash[i];
    id += NP_ALPHABET[byte >> 4];
    id += NP_ALPHABET[byte & 0x0f];
  }
  return id;
}

/**
 * @param {string} pemText
 * @returns {string}
 */
export function extensionIdFromPem(pemText) {
  return extensionIdFromPublicKeyDer(publicKeyDerFromPem(pemText));
}

/**
 * @param {string} keyPath
 * @returns {string}
 */
export function extensionIdFromKeyPath(keyPath) {
  const resolved = path.resolve(keyPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(
      `CRX key not found at ${resolved}. Set ${CRX_KEY_PATH_ENV} or pass --key <path>. Never commit private keys.`,
    );
  }
  const pem = fs.readFileSync(resolved, "utf8");
  return extensionIdFromPem(pem);
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ keyPath: string } | { help: true }}
 */
export function parseExtensionIdArgs(argv, env = process.env) {
  if (argv.includes("--help") || argv.includes("-h")) {
    return { help: true };
  }
  let keyPath = env[CRX_KEY_PATH_ENV] ?? "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--key" || arg === "-k") {
      keyPath = argv[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (arg.startsWith("--key=")) {
      keyPath = arg.slice("--key=".length);
    }
  }
  if (!keyPath.trim()) {
    throw new Error(
      `Missing CRX key path. Pass --key <pem> or set ${CRX_KEY_PATH_ENV}. Private keys must not be committed.`,
    );
  }
  return { keyPath: keyPath.trim() };
}

export function extensionIdHelpText() {
  return `Compute Chromium extension ID from an RSA PEM key.

Usage:
  node scripts/extension-id.mjs --key /secure/path/extension.pem
  ${CRX_KEY_PATH_ENV}=/secure/path/extension.pem node scripts/extension-id.mjs

The key file must remain outside git (secret store / CI secret mount).`;
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseExtensionIdArgs(argv);
  if ("help" in parsed) {
    process.stdout.write(`${extensionIdHelpText()}\n`);
    return;
  }
  const id = extensionIdFromKeyPath(parsed.keyPath);
  process.stdout.write(`${id}\n`);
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
