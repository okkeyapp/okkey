import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";

import { SystemUpdateError } from "./errors.ts";
import { parseVersion } from "./versions.ts";

/** Signed self-host update package. Feed URLs and uploaded files both use it. */
export const OFFLINE_PACKAGE_FORMAT = "okkey-offline-package";
export const OFFLINE_PACKAGE_FORMAT_VERSION = 1;
export const UPDATE_FEED_SCHEMA = "okkey.update-feed.v1";

export const UPDATE_COMPONENTS = ["okkey", "enterprise"] as const;
export type UpdateComponent = (typeof UPDATE_COMPONENTS)[number];

export const CORE_IMAGE_SERVICES = ["api", "web", "worker"] as const;

/**
 * Package image keys for enterprise updates. Kept for signed-package compatibility.
 * Runtime apply maps these onto the production compose services below.
 */
export const ENTERPRISE_IMAGE_SERVICES = ["enterprise-api", "enterprise-web", "enterprise-worker"] as const;

/**
 * Production compose hosts enterprise images on the same api/web/worker services
 * as core (via OKKEY_*_IMAGE). There is no separate enterprise-* compose overlay.
 */
export const ENTERPRISE_COMPOSE_SERVICES = {
  "enterprise-api": "api",
  "enterprise-web": "web",
  "enterprise-worker": "worker",
} as const satisfies Record<(typeof ENTERPRISE_IMAGE_SERVICES)[number], (typeof CORE_IMAGE_SERVICES)[number]>;

/** `.env` keys that select the image repository for each compose service. */
export const COMPOSE_IMAGE_ENV_KEYS = {
  api: "OKKEY_API_IMAGE",
  web: "OKKEY_WEB_IMAGE",
  worker: "OKKEY_WORKER_IMAGE",
} as const satisfies Record<(typeof CORE_IMAGE_SERVICES)[number], string>;

/**
 * Short-lived read-only registry credentials from an update feed.
 * They are not part of the signed package and must not be written to disk.
 */
export type RegistryPullCredentials = {
  server: string;
  username: string;
  password: string;
};

/**
 * Non-secret registry access hint from an enterprise update feed (TSK-486).
 * The update agent exchanges the local license key for a short-lived pull
 * token via tokenUrl; the feed itself never carries username/password/token.
 */
export type RegistryAccessHint = {
  registry: string;
  tokenUrl: string;
};

/**
 * Optional air-gap cosign material declared inside a signed package (TSK-317).
 * Paths are relative to the air-gap material root (OKKEY_COSIGN_OFFLINE_DIR or
 * an extracted offline-bundle cosign tree). Format version stays 1.
 */
export type OfflinePackageCosignOffline = {
  /** Relative path inside the air-gap material root (usually "trusted_root.json"). */
  trustedRootPath: string;
  /** Image key → relative cosign-save directory path. */
  localImageDirs: Record<string, string>;
};

export type OfflinePackagePayload = {
  format: typeof OFFLINE_PACKAGE_FORMAT;
  formatVersion: typeof OFFLINE_PACKAGE_FORMAT_VERSION;
  component: UpdateComponent;
  version: string;
  fromVersion: string;
  summary: string;
  releasedAt: string;
  imageTag: string;
  images: Record<string, string>;
  /** Required on enterprise packages. Compared with the running core before any change. */
  minCoreVersion?: string;
  /**
   * Optional offline cosign layout for isolated/air-gap applies (TSK-317).
   * When absent, the update agent may still use the conventional layout under
   * OKKEY_COSIGN_OFFLINE_DIR (`trusted_root.json` + `cosign/<image-key>/`).
   * Enterprise air-gap package builders live outside this repository; they should
   * ship the same conventional layout (or set this field) beside the signed package.
   */
  cosignOffline?: OfflinePackageCosignOffline;
};

export type SignedOfflinePackage = {
  payload: OfflinePackagePayload;
  signature: string;
  /**
   * Unsigned hint: SHA-256 fingerprint (SPKI DER, hex) of the signing key.
   * Used only to pick the key and to explain failures; never trusted on its own.
   */
  keyId?: string;
  /** Optional signed key rollover / revocation statements carried with the package. */
  keyStatements?: SignedKeyStatement[];
};

/** Independent signing-key sets. `core` verifies `okkey` packages, `enterprise` verifies enterprise packages. */
export const UPDATE_KEY_CHANNELS = ["core", "enterprise"] as const;
export type UpdateKeyChannel = (typeof UPDATE_KEY_CHANNELS)[number];

export function keyChannelForComponent(component: UpdateComponent): UpdateKeyChannel {
  return component === "enterprise" ? "enterprise" : "core";
}

export const KEY_STATEMENT_FORMAT = "okkey-update-key-statement";
export const KEY_STATEMENT_FORMAT_VERSION = 1;
/** Upper bound for statements in one feed, package, bundle, or apply request. */
export const MAX_KEY_STATEMENTS = 64;

export type KeyStatementAction = "trust" | "revoke";

/**
 * Signed body of a key rollover (`trust`) or revocation (`revoke`) statement.
 * The signature covers `canonicalJson(statement)`. There is no expiry field:
 * trust ends only through revocation.
 */
export type KeyStatement = {
  format: typeof KEY_STATEMENT_FORMAT;
  formatVersion: typeof KEY_STATEMENT_FORMAT_VERSION;
  channel: UpdateKeyChannel;
  action: KeyStatementAction;
  /** Fingerprint of the key being trusted or revoked. */
  keyId: string;
  /** Required for `trust`. Optional for `revoke` (must match keyId when present). */
  publicKey?: string;
  issuedAt: string;
  reason?: string;
};

export type SignedKeyStatement = {
  statement: KeyStatement;
  /** Fingerprint of the trusted key that produced `signature`. */
  signerKeyId: string;
  signature: string;
};

/** Key set view used by {@link verifyOfflinePackage}. Built by update-keyring.ts. */
export type PackageTrustKeys = {
  channel: UpdateKeyChannel;
  trusted: readonly { keyId: string; publicKeyPem: string }[];
  revoked: readonly { keyId: string; publicKeyPem?: string }[];
  /** Configuration problems. Any entry fails verification closed. */
  problems: readonly string[];
  /** Admin guidance appended when the signer is unknown (for example the env names to set). */
  unknownKeyHint?: string;
};

export type UpdateFeedPackage = {
  component: UpdateComponent;
  version: string;
  fromVersion: string;
  summary: string;
  releasedAt: string;
  packageUrl: string;
  packageSha256: string;
  registryCredentials?: RegistryPullCredentials;
  registryAccess?: RegistryAccessHint;
  /** Set on an enterprise package that must not run before this core version. */
  minCoreVersion: string | null;
  releaseNotesUrl: string | null;
};

export type UpdateFeedDocument = {
  schema: typeof UPDATE_FEED_SCHEMA;
  packages: UpdateFeedPackage[];
  registryCredentials?: RegistryPullCredentials;
  registryAccess?: RegistryAccessHint;
  /** Signed key rollover / revocation statements. Absent on feeds that predate key rotation. */
  keyStatements?: SignedKeyStatement[];
};

const SUMMARY_MAX = 280;

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => sortValue(entry));
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry === undefined) {
        continue;
      }
      sorted[key] = sortValue(entry);
    }
    return sorted;
  }
  return value;
}

export function normalizePublicKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  const withBreaks = trimmed.replace(/\\n/g, "\n");
  if (withBreaks.includes("BEGIN PUBLIC KEY")) {
    return withBreaks;
  }
  const compact = withBreaks.replace(/\s+/g, "");
  const lines = compact.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----\n`;
}

export function generateUpdateKeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/** SHA-256 hex digest of the SPKI DER encoding. This is the key ID used everywhere in update trust. */
export function publicKeyId(key: KeyObject): string {
  const der = key.export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("hex");
}

/** Short key ID for user-facing messages. Full IDs stay in logs and statements. */
export function shortKeyId(keyId: string): string {
  return keyId.slice(0, 16);
}

export function signOfflinePackage(
  payload: OfflinePackagePayload,
  privateKeyPem: string,
): SignedOfflinePackage {
  const key = createPrivateKey(privateKeyPem);
  const signature = sign(null, Buffer.from(canonicalJson(payload), "utf8"), key);
  return {
    payload,
    signature: signature.toString("base64"),
    keyId: publicKeyId(createPublicKey(key)),
  };
}

export type VerifiedPackage = {
  payload: OfflinePackagePayload;
  /** Fingerprint of the trusted key that verified the package. */
  keyId?: string;
};

/**
 * Verify an offline package. Missing key, missing signature, or a failed check
 * throws and must not be followed by an apply.
 *
 * `trust` is either one PEM (single trusted key, legacy callers) or a channel
 * key set: the package is accepted when any trusted, non-revoked key verifies it.
 * A signature that verifies only with a revoked key is rejected as KEY_REVOKED.
 */
export function verifyOfflinePackage(
  document: unknown,
  trust: string | PackageTrustKeys,
): VerifiedPackage {
  const envelope = asRecord(document);
  if (!envelope) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package must be a JSON object");
  }
  const signature = typeof envelope.signature === "string" ? envelope.signature.trim() : "";
  if (!signature) {
    throw new SystemUpdateError(
      400,
      "SIGNATURE_MISSING",
      "Package has no signature and was not applied",
    );
  }
  if (typeof trust === "string") {
    return verifyWithSingleKey(envelope, signature, trust);
  }
  return verifyWithKeySet(envelope, signature, trust);
}

function verifyWithSingleKey(
  envelope: Record<string, unknown>,
  signature: string,
  publicKeyPem: string,
): VerifiedPackage {
  const trusted = normalizePublicKey(publicKeyPem);
  if (!trusted) {
    throw new SystemUpdateError(
      400,
      "TRUST_KEY_MISSING",
      "No trusted public key is configured, so the package was not applied",
    );
  }

  let publicKey: KeyObject;
  let signatureBytes: Buffer;
  try {
    publicKey = createPublicKey(trusted);
    signatureBytes = Buffer.from(signature, "base64");
  } catch {
    throw new SystemUpdateError(
      400,
      "SIGNATURE_INVALID",
      "Package signature could not be checked and was not applied",
    );
  }
  if (signatureBytes.length === 0) {
    throw new SystemUpdateError(
      400,
      "SIGNATURE_MISSING",
      "Package has no signature and was not applied",
    );
  }

  const payload = envelope.payload;
  if (!verifyPayloadSignature(payload, publicKey, signatureBytes)) {
    throw new SystemUpdateError(
      400,
      "SIGNATURE_INVALID",
      "Package signature is invalid and was not applied",
    );
  }

  return { payload: parsePayload(payload), keyId: publicKeyId(publicKey) };
}

function verifyWithKeySet(
  envelope: Record<string, unknown>,
  signature: string,
  trust: PackageTrustKeys,
): VerifiedPackage {
  const label = trust.channel === "enterprise" ? "enterprise" : "core";
  if (trust.problems.length > 0) {
    throw new SystemUpdateError(
      400,
      "TRUST_KEY_INVALID",
      `The trusted ${label} update key configuration is invalid: ${trust.problems.join("; ")}. The package was not applied`,
    );
  }
  const signatureBytes = Buffer.from(signature, "base64");
  if (signatureBytes.length === 0) {
    throw new SystemUpdateError(
      400,
      "SIGNATURE_MISSING",
      "Package has no signature and was not applied",
    );
  }
  const declared =
    typeof envelope.keyId === "string" && /^[a-f0-9]{64}$/i.test(envelope.keyId.trim())
      ? envelope.keyId.trim().toLowerCase()
      : null;
  if (declared && trust.revoked.some((entry) => entry.keyId === declared)) {
    throw keyRevokedError(label, declared);
  }
  if (trust.trusted.length === 0) {
    const revokedNote =
      trust.revoked.length > 0 ? " Every previously trusted key has been revoked." : "";
    throw new SystemUpdateError(
      400,
      "TRUST_KEY_MISSING",
      `No trusted ${label} public key is configured, so the package was not applied.${revokedNote}`,
    );
  }

  const payload = envelope.payload;
  const ordered = [...trust.trusted].sort(
    (left, right) => Number(right.keyId === declared) - Number(left.keyId === declared),
  );
  for (const candidate of ordered) {
    const key = loadPublicKey(candidate.publicKeyPem);
    if (key && verifyPayloadSignature(payload, key, signatureBytes)) {
      return { payload: parsePayload(payload), keyId: candidate.keyId };
    }
  }
  for (const revoked of trust.revoked) {
    const key = revoked.publicKeyPem ? loadPublicKey(revoked.publicKeyPem) : null;
    if (key && verifyPayloadSignature(payload, key, signatureBytes)) {
      throw keyRevokedError(label, revoked.keyId);
    }
  }
  const hint = trust.unknownKeyHint ? ` ${trust.unknownKeyHint}` : "";
  if (declared && !trust.trusted.some((entry) => entry.keyId === declared)) {
    throw new SystemUpdateError(
      400,
      "TRUST_KEY_UNKNOWN",
      `Package is signed by ${label} key ${shortKeyId(declared)}, which this installation does not trust. ` +
        `This installation may have missed a signing key rollover.${hint} The package was not applied`,
    );
  }
  throw new SystemUpdateError(
    400,
    "SIGNATURE_INVALID",
    `Package signature is invalid and was not applied. It does not match any trusted ${label} key ` +
      `(${trust.trusted.map((entry) => shortKeyId(entry.keyId)).join(", ")}).${hint}`,
  );
}

function keyRevokedError(label: string, keyId: string): SystemUpdateError {
  return new SystemUpdateError(
    400,
    "KEY_REVOKED",
    `Package is signed by revoked ${label} key ${shortKeyId(keyId)} and was not applied`,
  );
}

function loadPublicKey(publicKeyPem: string): KeyObject | null {
  try {
    return createPublicKey(normalizePublicKey(publicKeyPem));
  } catch {
    return null;
  }
}

function verifyPayloadSignature(payload: unknown, key: KeyObject, signatureBytes: Buffer): boolean {
  try {
    return verify(null, Buffer.from(canonicalJson(payload), "utf8"), key, signatureBytes);
  } catch {
    throw new SystemUpdateError(
      400,
      "VERIFICATION_INTERRUPTED",
      "Package verification was interrupted and was not applied",
    );
  }
}

/**
 * Structural check for signed key statements in a feed, package, bundle, or apply request.
 * Signature and content checks happen when statements are applied to a key set
 * (update-keyring.ts), so an unsupported statement version is skipped there
 * instead of rejecting the whole document here.
 */
export function parseSignedKeyStatements(
  value: unknown,
  code: "FEED_INVALID" | "PACKAGE_INVALID",
): SignedKeyStatement[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new SystemUpdateError(400, code, "keyStatements must be an array");
  }
  if (value.length > MAX_KEY_STATEMENTS) {
    throw new SystemUpdateError(400, code, `keyStatements lists more than ${MAX_KEY_STATEMENTS} entries`);
  }
  const statements: SignedKeyStatement[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const statement = asRecord(record?.statement);
    const signerKeyId = typeof record?.signerKeyId === "string" ? record.signerKeyId.trim().toLowerCase() : "";
    const signature = typeof record?.signature === "string" ? record.signature.trim() : "";
    if (!record || !statement || !/^[a-f0-9]{64}$/.test(signerKeyId) || !signature || signature.length > 512) {
      throw new SystemUpdateError(400, code, "keyStatements entry is invalid");
    }
    statements.push({
      statement: statement as KeyStatement,
      signerKeyId,
      signature,
    });
  }
  return statements;
}

/** Remove signed key statements from an apply request or package envelope. */
export function takeKeyStatements(document: unknown): SignedKeyStatement[] {
  const record = asRecord(document);
  if (!record || !Object.prototype.hasOwnProperty.call(record, "keyStatements")) {
    return [];
  }
  const raw = record.keyStatements;
  delete record.keyStatements;
  return parseSignedKeyStatements(raw, "PACKAGE_INVALID") ?? [];
}

export function parsePayload(value: unknown): OfflinePackagePayload {
  const record = asRecord(value);
  if (!record) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package payload is missing");
  }
  if (record.format !== OFFLINE_PACKAGE_FORMAT || record.formatVersion !== OFFLINE_PACKAGE_FORMAT_VERSION) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Unsupported offline package format");
  }
  const component = record.component;
  if (component !== "okkey" && component !== "enterprise") {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Unknown package component");
  }
  const version = requiredText(record.version, "version");
  const fromVersion = requiredText(record.fromVersion, "fromVersion");
  const summary = requiredText(record.summary, "summary").slice(0, SUMMARY_MAX);
  const releasedAt = requiredText(record.releasedAt, "releasedAt");
  const imageTag = requiredText(record.imageTag, "imageTag");
  const images = parseImages(record.images);
  const minCoreVersion = parseMinCoreVersion(record.minCoreVersion);
  if (component === "okkey") {
    for (const service of CORE_IMAGE_SERVICES) {
      if (!images[service]) {
        throw new SystemUpdateError(
          400,
          "PACKAGE_INVALID",
          `Core package is missing the ${service} image`,
        );
      }
    }
  }
  if (component === "enterprise") {
    if (!minCoreVersion) {
      throw new SystemUpdateError(
        400,
        "PACKAGE_INVALID",
        "Enterprise package is missing minCoreVersion",
      );
    }
    for (const service of ENTERPRISE_IMAGE_SERVICES) {
      if (!images[service]) {
        throw new SystemUpdateError(
          400,
          "PACKAGE_INVALID",
          `Enterprise package is missing the ${service} image`,
        );
      }
    }
  }
  if (Object.keys(images).length === 0) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package does not list any images");
  }
  const cosignOffline = parseCosignOffline(record.cosignOffline, images);
  return {
    format: OFFLINE_PACKAGE_FORMAT,
    formatVersion: OFFLINE_PACKAGE_FORMAT_VERSION,
    component,
    version,
    fromVersion,
    summary,
    releasedAt,
    imageTag,
    images,
    ...(minCoreVersion ? { minCoreVersion } : {}),
    ...(cosignOffline ? { cosignOffline } : {}),
  };
}

/** Component named by the package, before the signature is trusted. */
export function claimedPackageComponent(document: unknown): UpdateComponent | null {
  const envelope = asRecord(document);
  const payload = asRecord(envelope?.payload);
  const component = payload?.component;
  if (component === "okkey" || component === "enterprise") {
    return component;
  }
  return null;
}

/**
 * Read feed or apply-request registry credentials.
 * Error text never includes the username, password, or server value.
 *
 * Accepts either:
 * - legacy secrets: { server, username, password }
 * - enterprise proxy hint (TSK-486): { registry|server, tokenUrl } without secrets
 */
export function readRegistryCredentials(
  value: unknown,
  code: "FEED_INVALID" | "PACKAGE_INVALID",
): RegistryPullCredentials | undefined {
  return readRegistryAuth(value, code).credentials;
}

export function readRegistryAuth(
  value: unknown,
  code: "FEED_INVALID" | "PACKAGE_INVALID",
): { credentials?: RegistryPullCredentials; access?: RegistryAccessHint } {
  if (value === undefined || value === null) {
    return {};
  }
  const record = asRecord(value);
  if (!record) {
    throw new SystemUpdateError(400, code, "Registry credentials must be an object");
  }
  const username = typeof record.username === "string" ? record.username.trim() : "";
  const password = typeof record.password === "string" ? record.password : "";
  const token = typeof record.token === "string" ? record.token : "";
  const server = normalizeRegistryServer(record.server ?? record.registry);
  const tokenUrlRaw = typeof record.tokenUrl === "string" ? record.tokenUrl.trim() : "";

  if (!password.trim() && !token.trim() && !username && server && tokenUrlRaw) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(tokenUrlRaw);
    } catch {
      throw new SystemUpdateError(400, code, "Registry tokenUrl is invalid");
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new SystemUpdateError(400, code, "Registry tokenUrl must use http or https");
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new SystemUpdateError(400, code, "Registry tokenUrl must not embed credentials");
    }
    return { access: { registry: server, tokenUrl: parsedUrl.toString() } };
  }

  if (
    !server ||
    !username ||
    username.length > 256 ||
    !password.trim() ||
    password.length > 4096 ||
    username.includes("\n") ||
    username.includes("\r") ||
    password.includes("\n") ||
    password.includes("\r")
  ) {
    throw new SystemUpdateError(400, code, "Registry credentials are incomplete");
  }
  return { credentials: { server, username, password } };
}

export function readRegistryAccessHint(
  value: unknown,
  code: "FEED_INVALID" | "PACKAGE_INVALID",
): RegistryAccessHint | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const record = asRecord(value);
  if (!record) {
    throw new SystemUpdateError(400, code, "Registry access must be an object");
  }
  const registry = normalizeRegistryServer(record.registry ?? record.server);
  const tokenUrlRaw = typeof record.tokenUrl === "string" ? record.tokenUrl.trim() : "";
  if (!registry || !tokenUrlRaw) {
    throw new SystemUpdateError(400, code, "Registry access must include registry and tokenUrl");
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(tokenUrlRaw);
  } catch {
    throw new SystemUpdateError(400, code, "Registry access tokenUrl is invalid");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new SystemUpdateError(400, code, "Registry access tokenUrl must use http or https");
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new SystemUpdateError(400, code, "Registry access tokenUrl must not embed credentials");
  }
  return { registry, tokenUrl: parsedUrl.toString() };
}

/** Remove registry credentials from an apply request so later steps cannot persist them. */
export function takeRegistryCredentials(document: unknown): RegistryPullCredentials | undefined {
  return takeRegistryAuth(document).credentials;
}

/** Remove registry auth material (secrets and/or access hint) from an apply request. */
export function takeRegistryAuth(document: unknown): {
  credentials?: RegistryPullCredentials;
  access?: RegistryAccessHint;
} {
  const record = asRecord(document);
  if (!record) {
    return {};
  }
  let credentials: RegistryPullCredentials | undefined;
  let access: RegistryAccessHint | undefined;
  if (Object.prototype.hasOwnProperty.call(record, "registryCredentials")) {
    const raw = record.registryCredentials;
    delete record.registryCredentials;
    const parsed = readRegistryAuth(raw, "PACKAGE_INVALID");
    credentials = parsed.credentials;
    access = parsed.access;
  }
  if (Object.prototype.hasOwnProperty.call(record, "registryAccess")) {
    const raw = record.registryAccess;
    delete record.registryAccess;
    access = readRegistryAccessHint(raw, "PACKAGE_INVALID") ?? access;
  }
  return { credentials, access };
}

export function parseUpdateFeed(value: unknown): UpdateFeedDocument {
  const record = asRecord(value);
  if (!record || record.schema !== UPDATE_FEED_SCHEMA || !Array.isArray(record.packages)) {
    throw new SystemUpdateError(400, "FEED_INVALID", "Update feed schema is not okkey.update-feed.v1");
  }
  const packages: UpdateFeedPackage[] = [];
  for (const entry of record.packages) {
    const item = asRecord(entry);
    if (!item) {
      throw new SystemUpdateError(400, "FEED_INVALID", "Update feed package is not an object");
    }
    const component = item.component;
    if (component !== "okkey" && component !== "enterprise") {
      throw new SystemUpdateError(400, "FEED_INVALID", "Update feed component is unknown");
    }
    const registryAuth = readRegistryAuth(item.registryCredentials, "FEED_INVALID");
    const registryAccess =
      readRegistryAccessHint(item.registryAccess, "FEED_INVALID") ?? registryAuth.access;
    packages.push({
      component,
      version: requiredText(item.version, "version"),
      fromVersion: requiredText(item.fromVersion, "fromVersion"),
      summary: requiredText(item.summary, "summary").slice(0, SUMMARY_MAX),
      releasedAt: requiredText(item.releasedAt, "releasedAt"),
      packageUrl: requiredHttpUrl(item.packageUrl),
      packageSha256: requiredSha256(item.packageSha256),
      ...(registryAuth.credentials ? { registryCredentials: registryAuth.credentials } : {}),
      ...(registryAccess ? { registryAccess } : {}),
      minCoreVersion: optionalVersion(item.minCoreVersion),
      releaseNotesUrl: optionalHttpUrl(item.releaseNotesUrl),
    });
  }
  const registryAuth = readRegistryAuth(record.registryCredentials, "FEED_INVALID");
  const registryAccess =
    readRegistryAccessHint(record.registryAccess, "FEED_INVALID") ?? registryAuth.access;
  const keyStatements = parseSignedKeyStatements(record.keyStatements, "FEED_INVALID");
  return {
    schema: UPDATE_FEED_SCHEMA,
    packages,
    ...(registryAuth.credentials ? { registryCredentials: registryAuth.credentials } : {}),
    ...(registryAccess ? { registryAccess } : {}),
    ...(keyStatements && keyStatements.length > 0 ? { keyStatements } : {}),
  };
}

export function assertHttpUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new SystemUpdateError(400, "FEED_INVALID", "Update URL must be an absolute http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SystemUpdateError(400, "FEED_INVALID", "Update URL must use http or https");
  }
  if (url.username || url.password) {
    throw new SystemUpdateError(400, "FEED_INVALID", "Update URL must not include credentials");
  }
  return url;
}

function optionalHttpUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  return requiredHttpUrl(value);
}

function optionalVersion(value: unknown): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  if (typeof value !== "string") {
    throw new SystemUpdateError(400, "FEED_INVALID", "minCoreVersion is invalid");
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80) {
    throw new SystemUpdateError(400, "FEED_INVALID", "minCoreVersion is invalid");
  }
  return trimmed;
}

function requiredHttpUrl(value: unknown): string {
  if (typeof value !== "string") {
    throw new SystemUpdateError(400, "FEED_INVALID", "packageUrl is required");
  }
  return assertHttpUrl(value).toString();
}

function requiredSha256(value: unknown): string {
  if (typeof value !== "string" || !/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new SystemUpdateError(400, "FEED_INVALID", "packageSha256 must be 64 hex characters");
  }
  return value.toLowerCase();
}

function parseImages(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package images are missing");
  }
  const images: Record<string, string> = {};
  for (const [service, image] of Object.entries(record)) {
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(service)) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package image service name is invalid");
    }
    if (typeof image !== "string" || image.trim() === "" || image.length > 300) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package image reference is invalid");
    }
    images[service] = image.trim();
  }
  return images;
}

function parseMinCoreVersion(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || !parseVersion(value.trim())) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "minCoreVersion must be a semantic version");
  }
  return value.trim();
}

/**
 * Validate optional cosignOffline metadata. Paths must be non-empty relative
 * paths (no absolute / `..` segments). localImageDirs keys must be a subset of
 * package image keys.
 */
function parseCosignOffline(
  value: unknown,
  images: Record<string, string>,
): OfflinePackageCosignOffline | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const record = asRecord(value);
  if (!record) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "cosignOffline must be an object");
  }
  const trustedRootPath = requiredRelativePath(record.trustedRootPath, "cosignOffline.trustedRootPath");
  const dirsRecord = asRecord(record.localImageDirs);
  if (!dirsRecord) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "cosignOffline.localImageDirs must be an object");
  }
  const localImageDirs: Record<string, string> = {};
  for (const [key, dir] of Object.entries(dirsRecord)) {
    if (!Object.prototype.hasOwnProperty.call(images, key)) {
      throw new SystemUpdateError(
        400,
        "PACKAGE_INVALID",
        `cosignOffline.localImageDirs key ${key} is not a package image`,
      );
    }
    localImageDirs[key] = requiredRelativePath(dir, `cosignOffline.localImageDirs.${key}`);
  }
  if (Object.keys(localImageDirs).length === 0) {
    throw new SystemUpdateError(
      400,
      "PACKAGE_INVALID",
      "cosignOffline.localImageDirs must list at least one image directory",
    );
  }
  return { trustedRootPath, localImageDirs };
}

function requiredRelativePath(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", `${field} is required`);
  }
  const trimmed = value.trim().replace(/\\/g, "/");
  if (trimmed.startsWith("/") || /^[A-Za-z]:/.test(trimmed) || trimmed.includes("\0")) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", `${field} must be a relative path`);
  }
  const parts = trimmed.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", `${field} must be a relative path`);
  }
  if (trimmed.length > 300) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", `${field} is too long`);
  }
  return trimmed;
}

function normalizeRegistryServer(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  const server = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?$/.test(server)) {
    return "";
  }
  return server;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", `${field} is required`);
  }
  return value.trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}
