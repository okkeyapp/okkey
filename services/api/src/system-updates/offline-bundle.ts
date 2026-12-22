import { createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inflateRawSync, deflateRawSync } from "node:zlib";

import { SystemUpdateError } from "./errors.ts";
import {
  MAX_KEY_STATEMENTS,
  parseSignedKeyStatements,
  verifyOfflinePackage,
  type OfflinePackagePayload,
  type PackageTrustKeys,
  type SignedKeyStatement,
  type UpdateComponent,
} from "./package-format.ts";
import { coreSatisfiesMinimum } from "./versions.ts";

/** One air-gap archive for a release. The zip carries the manifest and both signed packages. */
export const OFFLINE_BUNDLE_FORMAT = "okkey-offline-bundle";
export const OFFLINE_BUNDLE_FORMAT_VERSION = 1;

export const BUNDLE_MANIFEST_PATH = "manifest.json";
export const BUNDLE_CORE_PATH = "packages/okkey.okpkg";
export const BUNDLE_ENTERPRISE_PATH = "packages/enterprise.okpkg";
/** Optional signed key rollover / revocation statements for isolated installs. */
export const BUNDLE_KEY_STATEMENTS_PATH = "key-statements.json";
/** Conventional trusted-root path inside an air-gap zip that includes cosign material (TSK-317). */
export const BUNDLE_TRUSTED_ROOT_PATH = "trusted_root.json";
/** Conventional cosign-save directory prefix inside an air-gap zip (TSK-317). */
export const BUNDLE_COSIGN_DIR_PREFIX = "cosign/";

const APPLY_ORDER = ["okkey", "enterprise"] as const;

/**
 * Compressed zip stays under this size for the small JSON/`archiveBase64`
 * upload path (signed JSON packages only — no container layers or cosign-save trees).
 * Keep in lockstep with `OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES` in `@okkey/types`
 * (update-agent and the offline-bundle CLI load this module without a built types package).
 */
export const BUNDLE_MAX_ARCHIVE_BYTES = 1_000_000;
/**
 * Air-gap / release zip ceiling (TSK-317 / TSK-506).
 * Used by streaming upload (`POST /system/updates/apply-archive`) and cosign extract.
 * Override at runtime with `OKKEY_OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES` (tests).
 */
export const BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES = 512_000_000;
/**
 * JSON body that carries a max-size archive as base64.
 * Base64 expands by 4/3, plus a small envelope around `archiveBase64`.
 */
export const BUNDLE_MAX_DOCUMENT_BYTES = 4 * Math.ceil(BUNDLE_MAX_ARCHIVE_BYTES / 3) + 2048;
/** HTTP body ceiling for `POST /system/updates/apply` with an offline file. */
export const BUNDLE_MAX_APPLY_BODY_BYTES = BUNDLE_MAX_DOCUMENT_BYTES + 512;
export const BUNDLE_MAX_ENTRIES = 8;
/** Entry budget for air-gap zips that walk cosign-save directories (TSK-317). */
export const BUNDLE_MAX_AIRGAP_ENTRIES = 50_000;
export const BUNDLE_MAX_UNCOMPRESSED_ENTRY = BUNDLE_MAX_ARCHIVE_BYTES;
export const BUNDLE_MAX_UNCOMPRESSED_TOTAL = BUNDLE_MAX_ARCHIVE_BYTES * 2;
export const BUNDLE_MAX_AIRGAP_UNCOMPRESSED_ENTRY = BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES;
export const BUNDLE_MAX_AIRGAP_UNCOMPRESSED_TOTAL = BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES;
const BUNDLE_MAX_NAME_BYTES = 128;
const BUNDLE_MAX_AIRGAP_NAME_BYTES = 255;
const BUNDLE_RATIO_FLOOR = 64 * 1024;
const BUNDLE_MAX_RATIO = 100;

/** Env override for the air-gap archive ceiling (bytes). Used by tests to keep CI fast. */
export const AIRGAP_ARCHIVE_MAX_BYTES_ENV = "OKKEY_OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES";

/**
 * Resolve the air-gap archive size ceiling.
 * Prefers a positive integer from {@link AIRGAP_ARCHIVE_MAX_BYTES_ENV}, else the default.
 */
export function resolveAirgapArchiveMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[AIRGAP_ARCHIVE_MAX_BYTES_ENV];
  if (raw === undefined || raw.trim() === "") {
    return BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES;
  }
  return parsed;
}

export type OfflineBundleDocument = {
  format: typeof OFFLINE_BUNDLE_FORMAT;
  formatVersion: typeof OFFLINE_BUNDLE_FORMAT_VERSION;
  archiveBase64: string;
};

export type BuiltOfflineBundle = {
  zip: Buffer;
  /**
   * Web-UI JSON document with archiveBase64. Null when the zip includes cosign
   * air-gap material (too large for the upload path) — write the `.zip` instead.
   */
  document: OfflineBundleDocument | null;
  /** True when trusted_root / cosign-save trees were packed (TSK-317). */
  includesCosignOffline: boolean;
};

export type VerifiedOfflineBundle = {
  core: OfflinePackagePayload;
  enterprise: OfflinePackagePayload;
};

/** One PEM per channel, or a channel key set (multi-slot, rollover, revocation). */
export type OfflineBundleTrust = {
  corePublicKeyPem: string | PackageTrustKeys;
  enterprisePublicKeyPem: string | PackageTrustKeys;
};

/**
 * Either fixed trust, or a resolver that receives the signed key statements
 * carried by the bundle (`key-statements.json` and inner package envelopes)
 * and returns the key sets to verify with.
 */
export type OfflineBundleTrustInput =
  | OfflineBundleTrust
  | ((keyStatements: SignedKeyStatement[]) => OfflineBundleTrust);

export type BuildOfflineBundleOptions = {
  /** trusted_root.json bytes or UTF-8 string (TSK-317). */
  trustedRoot?: Buffer | string;
  /** Image key → absolute path to a `cosign save` directory. */
  cosignDirs?: Record<string, string>;
  /** Signed key statements written to `key-statements.json`. */
  keyStatements?: readonly SignedKeyStatement[];
};

export type ExtractedCosignOffline = {
  trustedRootPath: string;
  localImageDirs: Record<string, string>;
};

type ZipEntry = {
  name: string;
  data: Buffer;
};

export type ZipLimits = {
  maxArchiveBytes: number;
  maxEntries: number;
  maxUncompressedEntry: number;
  maxUncompressedTotal: number;
  maxNameBytes: number;
};

export const UI_ZIP_LIMITS: ZipLimits = {
  maxArchiveBytes: BUNDLE_MAX_ARCHIVE_BYTES,
  maxEntries: BUNDLE_MAX_ENTRIES,
  maxUncompressedEntry: BUNDLE_MAX_UNCOMPRESSED_ENTRY,
  maxUncompressedTotal: BUNDLE_MAX_UNCOMPRESSED_TOTAL,
  maxNameBytes: BUNDLE_MAX_NAME_BYTES,
};

/** Default air-gap zip limits (fixed 512 MB ceiling). Prefer {@link airgapZipLimits} when env override matters. */
export const AIRGAP_ZIP_LIMITS: ZipLimits = {
  maxArchiveBytes: BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES,
  maxEntries: BUNDLE_MAX_AIRGAP_ENTRIES,
  maxUncompressedEntry: BUNDLE_MAX_AIRGAP_UNCOMPRESSED_ENTRY,
  maxUncompressedTotal: BUNDLE_MAX_AIRGAP_UNCOMPRESSED_TOTAL,
  maxNameBytes: BUNDLE_MAX_AIRGAP_NAME_BYTES,
};

/** Air-gap zip limits with an optional env override for the archive byte ceiling. */
export function airgapZipLimits(env: NodeJS.ProcessEnv = process.env): ZipLimits {
  const maxArchiveBytes = resolveAirgapArchiveMaxBytes(env);
  return {
    maxArchiveBytes,
    maxEntries: BUNDLE_MAX_AIRGAP_ENTRIES,
    maxUncompressedEntry: maxArchiveBytes,
    maxUncompressedTotal: maxArchiveBytes,
    maxNameBytes: BUNDLE_MAX_AIRGAP_NAME_BYTES,
  };
}

/**
 * Pack the raw signed package files. Hashes cover those bytes, not a re-encoding.
 * `okkey` is the core component and is listed first.
 *
 * Optional cosign offline material (TSK-317): when `trustedRoot` / `cosignDirs`
 * are provided, the zip also includes `trusted_root.json` and `cosign/<key>/…`
 * and uses the air-gap size limit. The web-UI `document` is omitted in that case
 * (air-gap installs use the `.zip` plus `OKKEY_COSIGN_OFFLINE_DIR`).
 */
export function buildOfflineBundle(
  corePackage: Buffer,
  enterprisePackage: Buffer,
  options?: BuildOfflineBundleOptions,
): BuiltOfflineBundle {
  const cosignEntries = collectCosignZipEntries(options);
  const includesCosignOffline = cosignEntries.length > 0;
  const limits = includesCosignOffline ? AIRGAP_ZIP_LIMITS : UI_ZIP_LIMITS;
  const manifest = {
    format: OFFLINE_BUNDLE_FORMAT,
    formatVersion: OFFLINE_BUNDLE_FORMAT_VERSION,
    applyOrder: [...APPLY_ORDER],
    packages: [
      { component: "okkey", path: BUNDLE_CORE_PATH, sha256: sha256Hex(corePackage) },
      { component: "enterprise", path: BUNDLE_ENTERPRISE_PATH, sha256: sha256Hex(enterprisePackage) },
    ],
  };
  const zip = writeZip(
    [
      { name: BUNDLE_MANIFEST_PATH, data: Buffer.from(JSON.stringify(manifest), "utf8") },
      { name: BUNDLE_CORE_PATH, data: corePackage },
      { name: BUNDLE_ENTERPRISE_PATH, data: enterprisePackage },
      ...keyStatementEntries(options?.keyStatements),
      ...cosignEntries,
    ],
    limits,
  );
  if (zip.length > limits.maxArchiveBytes) {
    throw new SystemUpdateError(400, "PACKAGE_TOO_LARGE", "Offline bundle exceeds the size limit");
  }
  return {
    zip,
    includesCosignOffline,
    document: includesCosignOffline
      ? null
      : {
          format: OFFLINE_BUNDLE_FORMAT,
          formatVersion: OFFLINE_BUNDLE_FORMAT_VERSION,
          archiveBase64: zip.toString("base64"),
        },
  };
}

function keyStatementEntries(statements: readonly SignedKeyStatement[] | undefined): ZipEntry[] {
  if (!statements || statements.length === 0) {
    return [];
  }
  const parsed = parseSignedKeyStatements([...statements], "PACKAGE_INVALID") ?? [];
  return [
    {
      name: BUNDLE_KEY_STATEMENTS_PATH,
      data: Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`, "utf8"),
    },
  ];
}

function collectCosignZipEntries(options?: BuildOfflineBundleOptions): ZipEntry[] {
  if (!options?.trustedRoot && (!options?.cosignDirs || Object.keys(options.cosignDirs).length === 0)) {
    return [];
  }
  if (!options.trustedRoot) {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      "Air-gap cosign material requires trustedRoot together with cosignDirs",
    );
  }
  if (!options.cosignDirs || Object.keys(options.cosignDirs).length === 0) {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      "Air-gap cosign material requires cosignDirs together with trustedRoot",
    );
  }
  const trustedRoot =
    typeof options.trustedRoot === "string"
      ? Buffer.from(options.trustedRoot, "utf8")
      : options.trustedRoot;
  const entries: ZipEntry[] = [{ name: BUNDLE_TRUSTED_ROOT_PATH, data: trustedRoot }];
  for (const [key, dir] of Object.entries(options.cosignDirs)) {
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(key)) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", `Invalid cosign image key ${key}`);
    }
    const abs = path.resolve(dir);
    walkDirToZipEntries(abs, `${BUNDLE_COSIGN_DIR_PREFIX}${key}`, entries);
  }
  return entries;
}

function walkDirToZipEntries(absDir: string, zipPrefix: string, entries: ZipEntry[]): void {
  let names: string[];
  try {
    names = readdirSync(absDir);
  } catch {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      `Cosign save directory is missing: ${zipPrefix}`,
    );
  }
  // Ensure empty dirs still create a marker file so the layout is recoverable.
  if (names.length === 0) {
    entries.push({ name: `${zipPrefix}/.okkey-cosign-dir`, data: Buffer.from("okkey\n", "utf8") });
    return;
  }
  for (const name of names.sort()) {
    const abs = path.join(absDir, name);
    const info = statSync(abs);
    const zipName = `${zipPrefix}/${name}`;
    if (info.isDirectory()) {
      walkDirToZipEntries(abs, zipName, entries);
    } else if (info.isFile()) {
      entries.push({ name: zipName, data: readFileSync(abs) });
    }
  }
}

/**
 * Extract `trusted_root.json` and `cosign/<key>/…` from an air-gap bundle zip
 * into `destDir` (TSK-317). Returns absolute paths suitable for offline verify.
 * Does not apply packages — callers verify/apply separately.
 */
export function extractCosignOfflineFromBundleZip(
  zip: Buffer,
  destDir: string,
  limits: ZipLimits = airgapZipLimits(),
): ExtractedCosignOffline {
  const entries = readZip(zip, limits);
  const trusted = entries.get(BUNDLE_TRUSTED_ROOT_PATH);
  if (!trusted) {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      "Offline bundle is missing trusted_root.json cosign material",
    );
  }
  mkdirSync(destDir, { recursive: true });
  const trustedRootPath = path.join(destDir, BUNDLE_TRUSTED_ROOT_PATH);
  writeFileSync(trustedRootPath, trusted);

  const localImageDirs: Record<string, string> = {};
  for (const [name, data] of entries) {
    if (!name.startsWith(BUNDLE_COSIGN_DIR_PREFIX) || name.endsWith("/")) {
      continue;
    }
    const relative = name.slice(BUNDLE_COSIGN_DIR_PREFIX.length);
    const slash = relative.indexOf("/");
    if (slash <= 0) {
      continue;
    }
    const key = relative.slice(0, slash);
    const target = path.join(destDir, BUNDLE_COSIGN_DIR_PREFIX, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, data);
    localImageDirs[key] = path.join(destDir, BUNDLE_COSIGN_DIR_PREFIX, key);
  }
  if (Object.keys(localImageDirs).length === 0) {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      "Offline bundle is missing cosign/<image-key>/ material",
    );
  }
  return { trustedRootPath, localImageDirs };
}

export function isOfflineBundleDocument(document: unknown): boolean {
  const record = asRecord(document);
  return record?.format === OFFLINE_BUNDLE_FORMAT;
}

/**
 * Check the archive before any install change.
 * Each inner package is verified with its own key. A hash, order, path, or
 * component mismatch rejects the whole archive.
 *
 * JSON/`archiveBase64` documents use the small UI zip limits.
 * Raw zip `Buffer` values use air-gap limits (streaming release upload).
 */
export function verifyOfflineBundle(
  document: unknown,
  trust: OfflineBundleTrustInput,
  limits?: ZipLimits,
): VerifiedOfflineBundle {
  const entries = readBundleEntries(document, limits);
  const manifestBytes = entries.get(BUNDLE_MANIFEST_PATH);
  const coreBytes = entries.get(BUNDLE_CORE_PATH);
  const enterpriseBytes = entries.get(BUNDLE_ENTERPRISE_PATH);
  if (!manifestBytes || !coreBytes || !enterpriseBytes) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle is missing a required file");
  }

  const manifest = parseManifest(manifestBytes);
  if (
    manifest.applyOrder.length !== APPLY_ORDER.length ||
    manifest.applyOrder.some((component, index) => component !== APPLY_ORDER[index])
  ) {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      "Offline bundle apply order must be core, then enterprise",
    );
  }
  assertManifestPackage(manifest, "okkey", BUNDLE_CORE_PATH, coreBytes);
  assertManifestPackage(manifest, "enterprise", BUNDLE_ENTERPRISE_PATH, enterpriseBytes);

  const coreDocument = parseInnerPackage(coreBytes);
  const enterpriseDocument = parseInnerPackage(enterpriseBytes);
  const keys =
    typeof trust === "function"
      ? trust(
          collectBundleKeyStatements(
            entries.get(BUNDLE_KEY_STATEMENTS_PATH),
            coreDocument,
            enterpriseDocument,
          ),
        )
      : trust;
  const core = verifyInnerPackage(coreDocument, "okkey", keys.corePublicKeyPem);
  const enterprise = verifyInnerPackage(enterpriseDocument, "enterprise", keys.enterprisePublicKeyPem);
  const minimum = enterprise.minCoreVersion ?? "";
  if (!minimum || !coreSatisfiesMinimum(core.version, minimum)) {
    throw new SystemUpdateError(
      409,
      "CORE_UPDATE_REQUIRED",
      `Update core first. This enterprise package requires core ${minimum || "a newer core"} or newer. The bundled core is ${core.version}. Nothing was changed`,
    );
  }
  return { core, enterprise };
}

function parseInnerPackage(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle package is not JSON");
  }
}

function collectBundleKeyStatements(
  statementsFile: Buffer | undefined,
  ...packages: unknown[]
): SignedKeyStatement[] {
  const collected: SignedKeyStatement[] = [];
  if (statementsFile) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(statementsFile.toString("utf8")) as unknown;
    } catch {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle key-statements.json is not JSON");
    }
    collected.push(...(parseSignedKeyStatements(parsed, "PACKAGE_INVALID") ?? []));
  }
  for (const document of packages) {
    collected.push(...(parseSignedKeyStatements(asRecord(document)?.keyStatements, "PACKAGE_INVALID") ?? []));
  }
  if (collected.length > MAX_KEY_STATEMENTS) {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      `Offline bundle carries more than ${MAX_KEY_STATEMENTS} key statements`,
    );
  }
  return collected;
}

function verifyInnerPackage(
  parsed: unknown,
  expected: UpdateComponent,
  trust: string | PackageTrustKeys,
): OfflinePackagePayload {
  const payload = verifyOfflinePackage(parsed, trust).payload;
  if (payload.component !== expected) {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      "Offline bundle package does not match its manifest entry",
    );
  }
  return payload;
}

type ManifestPackage = {
  component: UpdateComponent;
  path: string;
  sha256: string;
};

type BundleManifest = {
  applyOrder: string[];
  packages: ManifestPackage[];
};

function parseManifest(bytes: Buffer): BundleManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle manifest is not JSON");
  }
  const record = asRecord(parsed);
  if (!record || record.format !== OFFLINE_BUNDLE_FORMAT || record.formatVersion !== OFFLINE_BUNDLE_FORMAT_VERSION) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle manifest format is not supported");
  }
  if (!Array.isArray(record.applyOrder) || !Array.isArray(record.packages)) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle manifest is incomplete");
  }
  if (record.packages.length !== APPLY_ORDER.length || record.applyOrder.length !== APPLY_ORDER.length) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle must contain core and enterprise only");
  }
  const packages: ManifestPackage[] = [];
  for (const entry of record.packages) {
    const item = asRecord(entry);
    const component = item?.component;
    const path = item?.path;
    const sha256 = item?.sha256;
    if (component !== "okkey" && component !== "enterprise") {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle manifest has an unknown component");
    }
    if (typeof path !== "string" || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle manifest entry is invalid");
    }
    packages.push({ component, path, sha256 });
  }
  return {
    applyOrder: record.applyOrder.map((entry) => (typeof entry === "string" ? entry : "")),
    packages,
  };
}

function assertManifestPackage(
  manifest: BundleManifest,
  component: UpdateComponent,
  path: string,
  bytes: Buffer,
): void {
  const matches = manifest.packages.filter((entry) => entry.component === component);
  if (matches.length !== 1) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle manifest component is missing");
  }
  const entry = matches[0];
  if (!entry || entry.path !== path) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle manifest path does not match the component");
  }
  const actual = sha256Hex(bytes);
  if (!hashesEqual(actual, entry.sha256)) {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      "Offline bundle package does not match the manifest hash",
    );
  }
}

function readBundleEntries(document: unknown, limits?: ZipLimits): Map<string, Buffer> {
  const resolved = limits ?? (Buffer.isBuffer(document) ? airgapZipLimits() : UI_ZIP_LIMITS);
  const zip = zipBytesFromDocument(document, resolved);
  const entries = readZip(zip, resolved);
  const required = new Set<string>([BUNDLE_MANIFEST_PATH, BUNDLE_CORE_PATH, BUNDLE_ENTERPRISE_PATH]);
  for (const name of entries.keys()) {
    if (required.has(name) || name === BUNDLE_KEY_STATEMENTS_PATH || isAllowedCosignBundleEntry(name)) {
      continue;
    }
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle contains an unknown entry");
  }
  return entries;
}

function isAllowedCosignBundleEntry(name: string): boolean {
  return name === BUNDLE_TRUSTED_ROOT_PATH || name.startsWith(BUNDLE_COSIGN_DIR_PREFIX);
}

function zipBytesFromDocument(document: unknown, limits: ZipLimits): Buffer {
  if (Buffer.isBuffer(document)) {
    return assertZipSize(document, limits.maxArchiveBytes);
  }
  const record = asRecord(document);
  if (!record || record.format !== OFFLINE_BUNDLE_FORMAT) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle format is not supported");
  }
  if (record.formatVersion !== OFFLINE_BUNDLE_FORMAT_VERSION) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle format version is not supported");
  }
  const encoded = record.archiveBase64;
  if (typeof encoded !== "string" || encoded.trim() === "") {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle is missing archiveBase64");
  }
  const compact = encoded.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle archive is not valid base64");
  }
  // Legacy JSON path always stays on the small UI ceiling even when air-gap limits are passed.
  return assertZipSize(Buffer.from(compact, "base64"), UI_ZIP_LIMITS.maxArchiveBytes);
}

function assertZipSize(zip: Buffer, maxArchiveBytes: number): Buffer {
  if (zip.length === 0 || zip.length > maxArchiveBytes) {
    throw new SystemUpdateError(400, "PACKAGE_TOO_LARGE", "Offline bundle exceeds the size limit");
  }
  return zip;
}

export function writeZip(entries: readonly ZipEntry[], limits: ZipLimits = UI_ZIP_LIMITS): Buffer {
  if (entries.length === 0 || entries.length > limits.maxEntries) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry count is not allowed");
  }
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    if (name.length === 0 || name.length > limits.maxNameBytes) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry name is invalid");
    }
    const compressed = deflateRawSync(entry.data);
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralDir, eocd]);
}

function readZip(zip: Buffer, limits: ZipLimits = UI_ZIP_LIMITS): Map<string, Buffer> {
  if (zip.length === 0 || zip.length > limits.maxArchiveBytes) {
    throw new SystemUpdateError(400, "PACKAGE_TOO_LARGE", "Offline bundle exceeds the size limit");
  }
  const eocd = findEocd(zip);
  const entryCount = zip.readUInt16LE(eocd + 10);
  const centralSize = zip.readUInt32LE(eocd + 12);
  const centralOffset = zip.readUInt32LE(eocd + 16);
  if (zip.readUInt16LE(eocd + 4) !== 0 || zip.readUInt16LE(eocd + 6) !== 0) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle spans more than one archive");
  }
  if (entryCount > limits.maxEntries) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle contains too many entries");
  }
  if (centralOffset + centralSize > eocd) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle directory is out of range");
  }

  const names = new Map<string, Buffer>();
  const ranges: Array<[number, number]> = [];
  let cursor = centralOffset;
  let uncompressedTotal = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > centralOffset + centralSize) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle directory is truncated");
    }
    if (zip.readUInt32LE(cursor) !== 0x02014b50) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle directory is invalid");
    }
    const flags = zip.readUInt16LE(cursor + 8);
    const method = zip.readUInt16LE(cursor + 10);
    const crc = zip.readUInt32LE(cursor + 16);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const uncompressedSize = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const localOffset = zip.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd + extraLength + commentLength > centralOffset + centralSize) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle directory is truncated");
    }
    const name = assertEntryName(zip.subarray(nameStart, nameEnd).toString("utf8"), limits.maxNameBytes);
    if (names.has(name)) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle contains a duplicate entry");
    }
    if ((flags & 0x0001) !== 0 || (flags & 0x0008) !== 0 || (flags & 0x0040) !== 0) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry cannot be read");
    }
    if (method !== 0 && method !== 8) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry compression is not supported");
    }
    if (
      compressedSize > limits.maxArchiveBytes ||
      uncompressedSize > limits.maxUncompressedEntry ||
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff
    ) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry exceeds the size limit");
    }
    if (
      uncompressedSize > BUNDLE_RATIO_FLOOR &&
      uncompressedSize / Math.max(compressedSize, 1) > BUNDLE_MAX_RATIO
    ) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry expands too far for its compressed size");
    }
    uncompressedTotal += uncompressedSize;
    if (uncompressedTotal > limits.maxUncompressedTotal) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle expands past the size limit");
    }

    if (localOffset + 30 > zip.length || zip.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry header is invalid");
    }
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const localExtraLength = zip.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > centralOffset) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry is out of range");
    }
    const localName = zip.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString("utf8");
    if (
      localName !== name ||
      zip.readUInt32LE(localOffset + 14) !== crc ||
      zip.readUInt32LE(localOffset + 18) !== compressedSize ||
      zip.readUInt32LE(localOffset + 22) !== uncompressedSize
    ) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry header does not match the directory");
    }
    for (const range of ranges) {
      if (localOffset < range[1] && dataEnd > range[0]) {
        throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entries overlap");
      }
    }
    ranges.push([localOffset, dataEnd]);

    const compressed = zip.subarray(dataStart, dataEnd);
    const data = inflateEntry(method, compressed, uncompressedSize);
    if (crc32(data) !== crc) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry checksum does not match");
    }
    names.set(name, data);
    cursor = nameEnd + extraLength + commentLength;
  }
  if (cursor !== centralOffset + centralSize) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle directory has trailing data");
  }
  return names;
}

function inflateEntry(method: number, compressed: Buffer, uncompressedSize: number): Buffer {
  if (method === 0) {
    if (compressed.length !== uncompressedSize) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry size does not match");
    }
    return Buffer.from(compressed);
  }
  try {
    const data = inflateRawSync(compressed, { maxOutputLength: uncompressedSize });
    if (data.length !== uncompressedSize) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry size does not match");
    }
    return data;
  } catch (error) {
    if (error instanceof SystemUpdateError) {
      throw error;
    }
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry could not be read");
  }
}

function findEocd(zip: Buffer): number {
  const min = Math.max(0, zip.length - 22 - 65535);
  for (let offset = zip.length - 22; offset >= min; offset -= 1) {
    if (zip.readUInt32LE(offset) !== 0x06054b50) {
      continue;
    }
    const commentLength = zip.readUInt16LE(offset + 20);
    if (offset + 22 + commentLength === zip.length) {
      return offset;
    }
  }
  throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle is not a zip archive");
}

/**
 * Reject names that would escape an extract directory.
 * The reader never writes entries to disk; the name is still checked first.
 */
export function assertEntryName(name: string, maxNameBytes: number = BUNDLE_MAX_NAME_BYTES): string {
  if (name.length === 0 || Buffer.byteLength(name, "utf8") > maxNameBytes) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry name is invalid");
  }
  if (name.includes("\0") || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry path is not allowed");
  }
  const parts = name.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline bundle entry path is not allowed");
  }
  return name;
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hashesEqual(actual: string, expected: string): boolean {
  const left = Buffer.from(actual, "hex");
  const right = Buffer.from(expected, "hex");
  if (left.length !== 32 || right.length !== 32) {
    return false;
  }
  return timingSafeEqual(left, right);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || Buffer.isBuffer(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let crc = index;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc & 1) === 1 ? (0xedb88320 ^ (crc >>> 1)) : crc >>> 1;
  }
  CRC_TABLE[index] = crc >>> 0;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    const tableValue = CRC_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = (tableValue ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
