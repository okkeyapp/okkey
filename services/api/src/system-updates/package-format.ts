import {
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

export function signOfflinePackage(
  payload: OfflinePackagePayload,
  privateKeyPem: string,
): SignedOfflinePackage {
  const key = createPrivateKey(privateKeyPem);
  const signature = sign(null, Buffer.from(canonicalJson(payload), "utf8"), key);
  return {
    payload,
    signature: signature.toString("base64"),
  };
}

export type VerifiedPackage = {
  payload: OfflinePackagePayload;
};

/**
 * Verify an offline package. Missing key, missing signature, or a failed check
 * throws and must not be followed by an apply.
 */
export function verifyOfflinePackage(document: unknown, publicKeyPem: string): VerifiedPackage {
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
  let valid = false;
  try {
    valid = verify(
      null,
      Buffer.from(canonicalJson(payload), "utf8"),
      publicKey,
      signatureBytes,
    );
  } catch {
    throw new SystemUpdateError(
      400,
      "VERIFICATION_INTERRUPTED",
      "Package verification was interrupted and was not applied",
    );
  }
  if (!valid) {
    throw new SystemUpdateError(
      400,
      "SIGNATURE_INVALID",
      "Package signature is invalid and was not applied",
    );
  }

  return { payload: parsePayload(payload) };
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
  return {
    schema: UPDATE_FEED_SCHEMA,
    packages,
    ...(registryAuth.credentials ? { registryCredentials: registryAuth.credentials } : {}),
    ...(registryAccess ? { registryAccess } : {}),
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
