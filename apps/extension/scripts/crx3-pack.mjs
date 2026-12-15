/**
 * Pack a Chromium extension directory into a signed CRX3 using an external PEM key.
 *
 * Requires OKKEY_EXTENSION_CRX_KEY_PATH (or --key). Never generates or commits keys.
 * Builds the ZIP archive in pure Node (no system `zip` binary).
 *
 * Usage:
 *   OKKEY_EXTENSION_CRX_KEY_PATH=/secure/key.pem \
 *     node scripts/crx3-pack.mjs --dir output/chrome-mv3 --out deploy/okkey.crx
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { crc32 } from "node:zlib";
import {
  CRX_KEY_PATH_ENV,
  extensionIdFromPem,
  publicKeyDerFromPem,
} from "./extension-id.mjs";

export const CRX_MAGIC = Buffer.from("Cr24");
/** CRX3 format version as little-endian u32. */
export const CRX_VERSION_LE = Buffer.from([3, 0, 0, 0]);
/** UTF-8 context prefix required by Chromium CRX3 proofs (includes trailing NUL). */
export const CRX3_SIGNATURE_CONTEXT = Buffer.from("CRX3 SignedData\u0000", "utf8");

/**
 * Encode an unsigned integer as a protobuf varint.
 * @param {number} value
 * @returns {Buffer}
 */
export function writeVarint(value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`varint requires a non-negative integer, got ${value}`);
  }
  // Use Math.floor division so values such as field tag
  // (10000 << 3) | 2 = 80002 encode as multi-byte varints (0x82 0xF1 0x04).
  const bytes = [];
  let n = value;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

/**
 * Protobuf length-delimited field (wire type 2). Tag is a proper varint so
 * high field numbers such as signed_header_data=10000 encode correctly
 * (tag bytes 0x82 0xF1 0x04).
 * @param {number} fieldNumber
 * @param {Buffer} value
 * @returns {Buffer}
 */
export function protoBytesField(fieldNumber, value) {
  if (!Number.isInteger(fieldNumber) || fieldNumber < 1) {
    throw new Error(`invalid protobuf field number: ${fieldNumber}`);
  }
  const tag = writeVarint((fieldNumber << 3) | 2);
  const len = writeVarint(value.length);
  return Buffer.concat([tag, len, value]);
}

/**
 * Build the exact byte stream signed by each CRX3 AsymmetricKeyProof:
 * "CRX3 SignedData\0" + le32(len(signed_header_data)) + signed_header_data + zip.
 * @param {Buffer} signedHeaderData
 * @param {Buffer} zipBytes
 * @returns {Buffer}
 */
export function buildCrx3SignedPayload(signedHeaderData, zipBytes) {
  const sizeLe = Buffer.alloc(4);
  sizeLe.writeUInt32LE(signedHeaderData.length, 0);
  return Buffer.concat([CRX3_SIGNATURE_CONTEXT, sizeLe, signedHeaderData, zipBytes]);
}

/**
 * @param {Buffer} publicKeyDer
 * @param {Buffer} signature
 * @param {Buffer} signedHeaderData
 * @returns {Buffer}
 */
export function buildCrxFileHeader(publicKeyDer, signature, signedHeaderData) {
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
 * SignedData { crx_id = 1 } — first 16 bytes of sha256(SPKI).
 * @param {Buffer} publicKeyDer
 * @returns {Buffer}
 */
export function buildSignedHeaderData(publicKeyDer) {
  const crxId = crypto.createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
  return protoBytesField(1, crxId);
}

/**
 * Recursively list files under root as POSIX-relative paths.
 * @param {string} rootDir
 * @returns {Array<{ relativePath: string, absolutePath: string }>}
 */
function listExtensionFiles(rootDir) {
  /** @type {Array<{ relativePath: string, absolutePath: string }>} */
  const out = [];
  /** @param {string} absDir @param {string} relDir */
  function walk(absDir, relDir) {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === "." || entry.name === "..") continue;
      const abs = path.join(absDir, entry.name);
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel.replaceAll("\\", "/"));
      } else if (entry.isFile()) {
        out.push({ relativePath: rel.replaceAll("\\", "/"), absolutePath: abs });
      }
    }
  }
  walk(rootDir, "");
  return out;
}

/**
 * Build an uncompressed (STORE) ZIP archive in pure Node.
 * @param {string} extensionDir
 * @returns {Buffer}
 */
export function zipExtensionDirectoryToBuffer(extensionDir) {
  const absDir = path.resolve(extensionDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Extension directory not found: ${absDir}`);
  }
  const manifestPath = path.join(absDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest.json missing in ${absDir}`);
  }

  const files = listExtensionFiles(absDir);
  if (files.length === 0) {
    throw new Error(`Extension directory is empty: ${absDir}`);
  }

  /** @type {Buffer[]} */
  const localParts = [];
  /** @type {Buffer[]} */
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const data = fs.readFileSync(file.absolutePath);
    const nameBuf = Buffer.from(file.relativePath, "utf8");
    const crc = crc32(data) >>> 0;
    const size = data.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(0, 8); // method STORE
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18); // compressed
    localHeader.writeUInt32LE(size, 22); // uncompressed
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    const local = Buffer.concat([localHeader, nameBuf, data]);
    localParts.push(local);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central directory signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(0, 10); // STORE
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra
    centralHeader.writeUInt16LE(0, 32); // comment
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(Buffer.concat([centralHeader, nameBuf]));
    offset += local.length;
  }

  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, central, end]);
}

/**
 * @param {{ header: Buffer, zipBytes: Buffer }} parts
 */
export function assembleCrx3(parts) {
  const headerSize = Buffer.alloc(4);
  headerSize.writeUInt32LE(parts.header.length, 0);
  return Buffer.concat([CRX_MAGIC, CRX_VERSION_LE, headerSize, parts.header, parts.zipBytes]);
}

/**
 * Parse a CRX3 buffer into header + zip and decode the RSA proof + signed data.
 * @param {Buffer} crxBytes
 */
export function parseCrx3(crxBytes) {
  if (crxBytes.length < 12) {
    throw new Error("CRX too short");
  }
  const magic = crxBytes.subarray(0, 4).toString("utf8");
  if (magic !== "Cr24") {
    throw new Error(`Invalid CRX magic: ${JSON.stringify(magic)}`);
  }
  const version = crxBytes.readUInt32LE(4);
  if (version !== 3) {
    throw new Error(`Unsupported CRX version: ${version}`);
  }
  const headerSize = crxBytes.readUInt32LE(8);
  if (12 + headerSize > crxBytes.length) {
    throw new Error("CRX header size exceeds file length");
  }
  const header = crxBytes.subarray(12, 12 + headerSize);
  const zipBytes = crxBytes.subarray(12 + headerSize);
  const decoded = decodeCrxFileHeader(header);
  return { magic, version, headerSize, header, zipBytes, ...decoded };
}

/**
 * Minimal protobuf map reader for length-delimited fields.
 * @param {Buffer} buf
 * @returns {Map<number, Buffer[]>}
 */
function readProtoBytesFields(buf) {
  /** @type {Map<number, Buffer[]>} */
  const fields = new Map();
  let i = 0;
  while (i < buf.length) {
    const tagRes = readVarint(buf, i);
    i = tagRes.next;
    const fieldNumber = tagRes.value >>> 3;
    const wireType = tagRes.value & 0x7;
    if (wireType !== 2) {
      throw new Error(`unsupported wire type ${wireType} for field ${fieldNumber}`);
    }
    const lenRes = readVarint(buf, i);
    i = lenRes.next;
    const value = buf.subarray(i, i + lenRes.value);
    i += lenRes.value;
    const list = fields.get(fieldNumber) ?? [];
    list.push(value);
    fields.set(fieldNumber, list);
  }
  return fields;
}

/**
 * @param {Buffer} buf
 * @param {number} offset
 */
function readVarint(buf, offset) {
  let value = 0;
  let shift = 0;
  let i = offset;
  while (i < buf.length) {
    const byte = buf[i];
    i += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      return { value, next: i };
    }
    shift += 7;
    if (shift > 70) {
      throw new Error("varint too long");
    }
  }
  throw new Error("truncated varint");
}

/**
 * @param {Buffer} header
 */
export function decodeCrxFileHeader(header) {
  const fields = readProtoBytesFields(header);
  const proofs = fields.get(2) ?? [];
  if (proofs.length < 1) {
    throw new Error("CRX header missing sha256_with_rsa proof");
  }
  const proofFields = readProtoBytesFields(proofs[0]);
  const publicKeyDer = proofFields.get(1)?.[0];
  const signature = proofFields.get(2)?.[0];
  const signedHeaderData = fields.get(10000)?.[0];
  if (!publicKeyDer || !signature || !signedHeaderData) {
    throw new Error("CRX header missing public_key, signature, or signed_header_data");
  }
  const signedFields = readProtoBytesFields(signedHeaderData);
  const crxId = signedFields.get(1)?.[0];
  if (!crxId || crxId.length !== 16) {
    throw new Error("CRX signed_header_data missing 16-byte crx_id");
  }
  return { publicKeyDer, signature, signedHeaderData, crxId };
}

/**
 * Verify a CRX3 produced by this packer (RSA-SHA256 over the CRX3 signed payload).
 * @param {Buffer} crxBytes
 * @returns {{ extensionId: string, ok: true }}
 */
export function verifyCrx3Signature(crxBytes) {
  const parsed = parseCrx3(crxBytes);
  const payload = buildCrx3SignedPayload(parsed.signedHeaderData, parsed.zipBytes);
  const publicKey = crypto.createPublicKey({
    key: parsed.publicKeyDer,
    format: "der",
    type: "spki",
  });
  const ok = crypto.verify("sha256", payload, publicKey, parsed.signature);
  if (!ok) {
    throw new Error("CRX3 RSA-SHA256 signature verification failed");
  }
  const expectedIdBytes = crypto
    .createHash("sha256")
    .update(parsed.publicKeyDer)
    .digest()
    .subarray(0, 16);
  if (!expectedIdBytes.equals(parsed.crxId)) {
    throw new Error("CRX3 crx_id does not match public key");
  }
  const alphabet = "abcdefghijklmnop";
  let extensionId = "";
  for (let i = 0; i < 16; i += 1) {
    const byte = parsed.crxId[i];
    extensionId += alphabet[byte >> 4];
    extensionId += alphabet[byte & 0x0f];
  }
  return { extensionId, ok: true };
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

  const zipBytes = zipExtensionDirectoryToBuffer(input.extensionDir);
  const signedHeaderData = buildSignedHeaderData(publicKeyDer);
  // CRX3 proofs sign: "CRX3 SignedData\0" + le32(len) + signed_header_data + zip.
  const signedPayload = buildCrx3SignedPayload(signedHeaderData, zipBytes);
  const signature = crypto.sign("sha256", signedPayload, privateKey);
  const header = buildCrxFileHeader(publicKeyDer, signature, signedHeaderData);
  const crx = assembleCrx3({ header, zipBytes });

  fs.mkdirSync(path.dirname(path.resolve(input.outPath)), { recursive: true });
  fs.writeFileSync(input.outPath, crx);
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
