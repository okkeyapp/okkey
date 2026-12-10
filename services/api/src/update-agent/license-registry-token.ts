/**
 * Enterprise registry-token client for the update agent (TSK-486).
 *
 * The license server issues a short-lived registry token:
 * POST /v1/enterprise-updates/registry-token with X-Okkey-License-Key →
 * { token, username, expiresIn, registry, scopes }.
 */
import { SystemUpdateError } from "../system-updates/errors.ts";
import type {
  RegistryAccessHint,
  RegistryPullCredentials,
} from "../system-updates/package-format.ts";

export const DEFAULT_ENTERPRISE_REGISTRY_TOKEN_URL =
  "https://license.okkey.io/v1/enterprise-updates/registry-token";
export const ENTERPRISE_REGISTRY_TOKEN_URL_ENV = "OKKEY_ENTERPRISE_REGISTRY_TOKEN_URL";
export const LICENSE_KEY_ENV = "OKKEY_LICENSE_KEY";
export const ENTERPRISE_LICENSE_HEADER = "X-Okkey-License-Key";

export const REGISTRY_TOKEN_EXPIRY_MARGIN_MS = 60_000;

export type { RegistryAccessHint };

type CachedToken = RegistryPullCredentials & { expiresAtMs: number };

let cached: CachedToken | null = null;

export function clearLicenseRegistryTokenCache(): void {
  cached = null;
}

export function normalizeRegistryHost(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
}

export function resolveEnterpriseRegistryTokenUrl(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromExplicit = (explicit ?? "").trim();
  if (fromExplicit) {
    return assertHttpUrl(fromExplicit);
  }
  const fromEnv = (env[ENTERPRISE_REGISTRY_TOKEN_URL_ENV] ?? "").trim();
  if (fromEnv) {
    return assertHttpUrl(fromEnv);
  }
  return DEFAULT_ENTERPRISE_REGISTRY_TOKEN_URL;
}

export function parseRegistryAccessHint(value: unknown): RegistryAccessHint | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.password === "string" && record.password.trim()) {
    return undefined;
  }
  if (typeof record.token === "string" && record.token.trim()) {
    return undefined;
  }
  const registryRaw =
    typeof record.registry === "string"
      ? record.registry
      : typeof record.server === "string"
        ? record.server
        : "";
  const tokenUrlRaw = typeof record.tokenUrl === "string" ? record.tokenUrl : "";
  const registry = normalizeRegistryHost(registryRaw);
  if (!registry || !tokenUrlRaw.trim()) {
    return undefined;
  }
  try {
    return { registry, tokenUrl: assertHttpUrl(tokenUrlRaw.trim()) };
  } catch {
    return undefined;
  }
}

export const LICENSE_KEY_MISSING_MESSAGE =
  "OKKEY_LICENSE_KEY is not set. Add it to .env, restart api and update-agent, then retry the enterprise update. Nothing was changed";

export async function resolveEnterprisePullCredentials(input: {
  existing?: RegistryPullCredentials;
  access?: RegistryAccessHint;
  licenseKey?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<RegistryPullCredentials | undefined> {
  if (input.existing?.password && input.existing.username && input.existing.server) {
    return {
      server: normalizeRegistryHost(input.existing.server),
      username: input.existing.username.trim(),
      password: input.existing.password,
    };
  }
  const env = input.env ?? process.env;
  const licenseKey = (input.licenseKey ?? env[LICENSE_KEY_ENV] ?? "").trim();
  if (!licenseKey) {
    // Feed registryAccess means a standard enterprise install must exchange
    // OKKEY_LICENSE_KEY for a pull token. Offline/anonymous paths without a
    // hint keep working (FREE / air-gap with local images).
    if (input.access?.registry || input.access?.tokenUrl) {
      throw new SystemUpdateError(400, "LICENSE_KEY_MISSING", LICENSE_KEY_MISSING_MESSAGE);
    }
    return undefined;
  }
  const now = input.now ?? Date.now;
  if (cached && cached.expiresAtMs > now()) {
    if (
      input.access?.registry &&
      normalizeRegistryHost(input.access.registry) !== cached.server
    ) {
      cached = null;
    } else {
      return { server: cached.server, username: cached.username, password: cached.password };
    }
  }
  const tokenUrl = resolveEnterpriseRegistryTokenUrl(input.access?.tokenUrl, env);
  const issued = await requestLicenseRegistryToken({
    licenseKey,
    tokenUrl,
    fetchImpl: input.fetchImpl,
  });
  const preferred = input.access?.registry
    ? normalizeRegistryHost(input.access.registry)
    : "";
  const server = preferred || issued.registry;
  const credentials: RegistryPullCredentials = {
    server,
    username: issued.username,
    password: issued.token,
  };
  const expiresAtMs = now() + Math.max(1, issued.expiresIn) * 1000 - REGISTRY_TOKEN_EXPIRY_MARGIN_MS;
  cached = expiresAtMs > now() ? { ...credentials, expiresAtMs } : null;
  return credentials;
}

async function requestLicenseRegistryToken(options: {
  licenseKey: string;
  tokenUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<{ token: string; username: string; expiresIn: number; registry: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let url: URL;
  try {
    url = new URL(options.tokenUrl);
  } catch {
    throw new SystemUpdateError(400, "REGISTRY_TOKEN_MISCONFIGURED", "Enterprise registry token URL is invalid");
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !loopback) {
    throw new SystemUpdateError(400, "REGISTRY_TOKEN_MISCONFIGURED", "Enterprise registry token URL must use https");
  }
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "POST",
      redirect: "manual",
      headers: {
        Accept: "application/json",
        [ENTERPRISE_LICENSE_HEADER]: options.licenseKey,
        "User-Agent": "okkey-update-agent-registry-token",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new SystemUpdateError(
      503,
      "REGISTRY_TOKEN_UNAVAILABLE",
      "Enterprise registry proxy is unavailable",
    );
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new SystemUpdateError(
      503,
      "REGISTRY_TOKEN_UNAVAILABLE",
      "Enterprise registry token endpoint returned a redirect",
    );
  }
  const text = await response.text();
  if (response.status === 401 || response.status === 403) {
    throw new SystemUpdateError(
      response.status,
      "REGISTRY_LICENSE_REJECTED",
      response.status === 401
        ? "Enterprise license was not accepted for registry pull (missing or blank key)"
        : "Enterprise license was not accepted for registry pull",
    );
  }
  if (response.status === 503) {
    throw new SystemUpdateError(
      503,
      "REGISTRY_TOKEN_UNAVAILABLE",
      "Enterprise registry proxy is unavailable",
    );
  }
  if (!response.ok || text.length > 65_536) {
    throw new SystemUpdateError(
      response.status >= 500 ? 503 : 502,
      "REGISTRY_TOKEN_UNAVAILABLE",
      `Enterprise registry token endpoint returned HTTP ${response.status}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SystemUpdateError(502, "REGISTRY_TOKEN_INVALID", "Enterprise registry token response was not valid JSON");
  }
  const record = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const token = typeof record.token === "string" ? record.token.trim() : "";
  const username = typeof record.username === "string" ? record.username.trim() : "";
  const registry = normalizeRegistryHost(typeof record.registry === "string" ? record.registry : "");
  const expiresIn = typeof record.expiresIn === "number" ? record.expiresIn : Number.NaN;
  if (
    !token ||
    token === options.licenseKey ||
    !username ||
    !registry ||
    !Number.isInteger(expiresIn) ||
    expiresIn <= 0 ||
    expiresIn > 3600
  ) {
    throw new SystemUpdateError(502, "REGISTRY_TOKEN_INVALID", "Enterprise registry token response is incomplete");
  }
  return { token, username, expiresIn, registry };
}

function assertHttpUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("invalid url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("invalid url");
  }
  if (url.username || url.password) {
    throw new Error("invalid url");
  }
  return url.toString();
}
