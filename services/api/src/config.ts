import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertCryptoPolicyMatrix,
  getAllowedCryptoProfileVersionsByEnv,
  getDefaultCryptoRolloutModeByEnv,
  isCryptoProfileVersionAllowedByEnv,
  type CryptoRolloutMode,
  type DeployEnv,
} from "./crypto/policy-matrix.ts";
import type { PlanTier } from "@okkey/types";
import {
  applyEnterpriseBackendEnvToProcess,
  loadEnterpriseBackendEnv,
} from "./enterpriseEnv.ts";
import {
  enterpriseModulesUnknownTokens,
  isEnterpriseModulesRequested,
  parseEnterpriseModulesEnv,
} from "./enterprise-modules-env.ts";
import { effectiveDeploymentMode } from "./deployment-mode.ts";
import { resolveEmailDeliveryMode, type EmailDeliveryMode } from "./email/queue.ts";
import {
  normalizeEmailLogoUrl,
  parseEmailHttpApiInlineMode,
  type EmailHttpApiInlineMode,
} from "./email/http-api-inline-mode.ts";
import { parseFaviconProvider, type FaviconProvider } from "./favicon/fetch-remote.ts";
import { resolveCoreUpdateFeedUrl } from "./system-updates/core-feed.ts";
import {
  CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV,
  resolveTrustedCorePublicKey,
} from "./system-updates/trusted-key.ts";

type NodeEnv = "development" | "test" | "production";
type EmailProvider = "logger" | "smtp" | "http-api" | "ses";
type CryptoRolloutState = "resume" | "stop";

export type { EmailHttpApiInlineMode };

/** Built-in fallback From address. It is not a real mailbox and is never shown as a configured sender. */
export const DEFAULT_EMAIL_FROM = "no-reply@okkey.local";

export type DeploymentMode = "self_hosted" | "saas";

export interface ApiConfig {
  nodeEnv: NodeEnv;
  deployEnv: DeployEnv;
  /**
   * Env request from `OKKEY_DEPLOYMENT_MODE` (`saas` = hosted). An env value
   * alone never makes the instance hosted — see {@link hostedDeploymentConfirmed}
   * and {@link deploymentMode} (effective).
   */
  deploymentModeRequested: DeploymentMode;
  /**
   * Plugin confirmation that a signed hosted (SaaS) token is present.
   * Default `false`. Set only via `setHostedDeploymentConfirmed`.
   */
  hostedDeploymentConfirmed: boolean;
  /**
   * Effective product deployment mode: hosted (`saas`) only when the env
   * requests it and {@link hostedDeploymentConfirmed} is true; otherwise
   * `self_hosted`. Always keep this in sync via `effectiveDeploymentMode` —
   * do not assign the raw env value here.
   */
  deploymentMode: DeploymentMode;
  /** Running core image tag (`OKKEY_VERSION`, else `OKKEY_IMAGE_TAG`). */
  systemVersion: string;
  /**
   * This repository's commit that built the running core image (`OKKEY_GIT_SHA`).
   * Never a packaging/wrapper revision. Empty when unknown.
   */
  gitSha: string;
  /** Release tag when the image was built from a tag (`OKKEY_RELEASE_TAG`). */
  releaseTag: string;
  /** Installed enterprise module version, when the sibling reports one. */
  enterpriseVersion: string;
  /** Full git commit for the enterprise sibling (`OKKEY_ENTERPRISE_GIT_SHA`). */
  enterpriseGitSha: string;
  /**
   * Core (okkey) update feed URL.
   * `OKKEY_UPDATE_CORE_FEED_URL` overrides the GitHub Releases default.
   * `OKKEY_UPDATE_FEED_URL` is the previous name and still overrides when the
   * core name is empty. An enterprise feed is a separate setting.
   * This is not a license server.
   */
  updateCoreFeedUrl: string;
  /**
   * Optional enterprise feed URL (`OKKEY_UPDATE_ENTERPRISE_FEED_URL`).
   * Empty means there is no separate enterprise check.
   * Contacted only when enterprise modules are installed.
   */
  updateEnterpriseFeedUrl: string;
  /** Enterprise feed credential (`OKKEY_LICENSE_KEY`). Sent only to that feed host origin. */
  enterpriseLicenseKey: string;
  /** When true, update checks and feed downloads do not call the network. */
  updateIsolated: boolean;
  /** Base URL of the dedicated update agent. Empty disables apply. */
  updateAgentUrl: string;
  updateAgentToken: string;
  /**
   * Ed25519 SPKI public key used to verify signed core offline packages.
   * Resolved from OKKEY_UPDATE_TRUSTED_PUBLIC_KEY, or the built-in default when
   * that env value is empty. Same resolution as the update agent.
   */
  updateTrustedPublicKey: string;
  /**
   * Plan assigned to newly created workspaces (catalog / billing display).
   * Always FREE. Self-hosted paid features unlock from loaded modules, not this column.
   */
  defaultWorkspacePlanTier: PlanTier;
  port: number;
  logLevel: string;
  corsOrigin: string;
  databaseUrl: string;
  /**
   * pg Pool: how long to wait for a free client (`connectionTimeoutMillis`).
   * Env: `PG_POOL_CONNECTION_TIMEOUT_MS` (default 10000).
   */
  pgPoolConnectionTimeoutMillis: number;
  /**
   * Postgres `idle_in_transaction_session_timeout` for pool clients (ms).
   * Env: `PG_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS` (default 60000).
   * Migrations clear this with SET LOCAL for the migration transaction.
   */
  pgIdleInTransactionSessionTimeoutMs: number;
  /**
   * Postgres `statement_timeout` for pool clients (ms). `0` disables.
   * Env: `PG_STATEMENT_TIMEOUT_MS` (default 120000).
   * Migrations clear this with SET LOCAL for the migration transaction.
   */
  pgStatementTimeoutMs: number;
  /**
   * Enable TCP keepalive on pg Pool sockets.
   * Env: `PG_POOL_KEEPALIVE` (default true).
   */
  pgPoolKeepAlive: boolean;
  /**
   * Delay before the first TCP keepalive probe (ms).
   * Env: `PG_POOL_KEEPALIVE_INITIAL_DELAY_MS` (default 10000).
   */
  pgPoolKeepAliveInitialDelayMillis: number;
  redisUrl: string;
  authCodeTtlSeconds: number;
  authResendCooldownSeconds: number;
  authCodeMaxAttempts: number;
  authRateLimitWindowSeconds: number;
  authRateLimitStartPerEmail: number;
  authRateLimitStartPerIp: number;
  /**
   * Public invite preview (`GET /invitations/:token`) per-IP budget.
   * Separate from email-start: each invite open can issue several GETs.
   */
  invitePreviewRateLimitPerIp: number;
  authRateLimitConfirmPerIp: number;
  authRateLimitResendPerIp: number;
  /** POST /auth/login/master-password per-account budget within `authRateLimitWindowSeconds`. */
  authRateLimitLoginKeyPerEmail: number;
  /** Same window, keyed by client IP. */
  authRateLimitLoginKeyPerIp: number;
  /** POST /auth/register/complete per-IP budget within `authRateLimitWindowSeconds`. */
  authRateLimitRegisterCompletePerIp: number;
  /** Same window; keyed by email from the auth state (normalized). */
  authRateLimitRegisterCompletePerEmail: number;
  registrationAuthStateTtlSeconds: number;
  registrationResultTtlSeconds: number;
  /**
   * TTL for the post-registration bootstrap Bearer (`registration_recovery` scope).
   * Default 900s (15 minutes). Full sessions use `sessionTtlSeconds`.
   */
  registrationBootstrapSessionTtlSeconds: number;
  deviceApprovalTtlSeconds: number;
  /** Server secret: AES key for TOTP at rest, backup-code pepper, session binding */
  sessionSecret: string;
  sessionTtlSeconds: number;
  /** After email confirm, TTL for auth state when 2FA is still required */
  authPendingTwoFactorTtlSeconds: number;
  totpEnrollmentTtlSeconds: number;
  twoFactorVerifyMaxAttemptsPerState: number;
  twoFactorVerifyClockSteps: number;
  authRateLimitTwoFactorVerifyPerIp: number;
  twoFactorBackupCodesCount: number;
  /** In production, only Bearer sessions authenticate; X-User-Id is ignored */
  allowHeaderUserIdAuth: boolean;
  /**
   * Raw `ENTERPRISE_MODULES` value (pass-through for the loaded plugin).
   * Grammar: `true` / `all` / comma-separated module ids → requested;
   * empty / `false` / `0` → off. Unknown tokens are ignored for enablement.
   * Does **not** enable optional-module entitlements by itself.
   */
  enterpriseModulesEnv: string;
  /**
   * Parsed request: load the sibling plugin when the path is loadable.
   * Fail-closed for entitlements until the plugin confirms a verified license
   * via `setEnterpriseLicenseVerified`.
   */
  enterpriseModulesRequested: boolean;
  /**
   * Unknown tokens from `ENTERPRISE_MODULES` (logged at startup; never enable extras).
   */
  enterpriseModulesUnknownTokens: readonly string[];
  /**
   * Sibling plugin path is loadable and modules were requested.
   * Plugin code may register; entitlements stay off until
   * {@link enterpriseLicenseVerified} is set.
   */
  enterpriseModulesEnabled: boolean;
  enterpriseModulesPath: string;
  /**
   * License confirmation from the loaded enterprise plugin.
   * Default `false` (fail-closed). Optional modules / ENTERPRISE entitlements
   * on self-host require this to be `true`. Not read from the environment.
   */
  enterpriseLicenseVerified: boolean;
  /**
   * License / SaaS subscription lapse reported by the plugin (soft-lock).
   * Independent of {@link enterpriseLicenseVerified}: expired licenses may clear
   * verification while setting this so paid-feature reads stay allowed and
   * create/update return 402. Default `false` (fail-closed when an older plugin
   * never calls `setEnterpriseLicenseLapsed`). Not read from the environment.
   */
  enterpriseLicenseLapsed: boolean;
  /**
   * ISO-8601 license / subscription end instant reported by the plugin.
   * On self-hosted this is the Enterprise updates-until date. Used for
   * pre-expiry admin banners on self-hosted and SaaS. Null until the plugin
   * publishes a date. Not read from the environment; never log the raw license
   * payload.
   */
  enterpriseLicenseExpiresAt: string | null;
  /**
   * Self-hosted: signed license is present but this Enterprise build was released
   * after updates-until. Modules stay off (Free / 403), not soft-locked (402).
   * Default `false` when an older plugin never calls
   * `setEnterpriseLicenseBuildPastUpdatesUntil`. Not read from the environment.
   */
  enterpriseLicenseBuildPastUpdatesUntil: boolean;
  defaultEmailLocale: string;
  /** Base URL for links in transactional email (e.g. https://app.example.com); empty = text-only hints */
  publicAppBaseUrl: string;
  emailFrom: string;
  /**
   * Sales inbox for workspace plan-change / license purchase requests (manual fulfillment).
   * Resolved from `OKKEY_SALES_EMAIL`; unset, empty, or whitespace-only uses
   * {@link DEFAULT_OKKEY_SALES_EMAIL}.
   */
  salesEmail: string;
  emailProvider: EmailProvider;
  /**
   * `sync` — send in-process (local/dev default).
   * `queue` — API enqueues to Redis; worker delivers (production / self-host default).
   */
  emailDeliveryMode: EmailDeliveryMode;
  /**
   * Secret for sealing verification-code payloads in the email dead-letter queue.
   * Prefer dedicated `EMAIL_DEAD_LETTER_SEAL_KEY` (install.sh generates it); falls back to
   * `SESSION_SECRET` so upgrades without a reinstall keep a stable key across restarts.
   */
  emailDeadLetterSealSecret: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  emailApiEndpoint: string;
  emailApiKey: string;
  emailApiTimeoutMs: number;
  /**
   * `EMAIL_HTTP_API_INLINE` for `EMAIL_PROVIDER=http-api`:
   * how the Okkey mark is represented when HTML uses `cid:okkey-mark`.
   * Default `cid` — include `inlineAttachments` in the JSON body.
   */
  emailHttpApiInlineMode: EmailHttpApiInlineMode;
  /**
   * Absolute https URL for the Okkey mark when `emailHttpApiInlineMode` is `url`
   * (`EMAIL_LOGO_URL`). Ignored for other modes.
   */
  emailLogoUrl: string;
  /** AWS SES / SES-compatible (Yandex Postbox) region for SigV4. */
  sesRegion: string;
  sesAccessKeyId: string;
  sesSecretAccessKey: string;
  /** Optional origin or full URL; empty = `https://email.{region}.amazonaws.com`. */
  sesEndpoint: string;
  sesTimeoutMs: number;
  capsuleOpenRateLimitPerIp: number;
  capsuleRateLimitWindowSeconds: number;
  geoIpEnabled: boolean;
  geoIpProvider: string;
  geoIpDbPath: string;
  geoIpAutoUpdate: boolean;
  trustedProxyHops: number;
  allowedCryptoProfileVersions: number[];
  cryptoRolloutMode: CryptoRolloutMode;
  cryptoRolloutEnabled: boolean;
  cryptoRolloutState: CryptoRolloutState;
  cryptoRolloutStopWritePaths: string[];
  /** Snowflake worker id for server-generated entity ids (0–1023). */
  snowflakeNodeId: number;
  /** WebAuthn relying party ID (e.g. localhost or app.okkey.app). */
  webauthnRpId: string;
  webauthnRpName: string;
  /**
   * Allowed browser/desktop origins for WebAuthn ceremonies (comma-separated env).
   * Include Tauri webview origins when the desktop client enrolls or asserts passkeys.
   */
  webauthnOrigins: string[];
  webauthnChallengeTtlSeconds: number;
  /**
   * How `/favicon/preview` resolves website icons.
   * - `off` (default when unset): do not fetch; clients show a monogram.
   * - `client`: clients may load the site favicon themselves; this API does not fetch.
   * - `direct`: explicit opt-in; fetch from the site origin only.
   * - `google`: explicit opt-in; uses Google's favicon service.
   */
  faviconProvider: FaviconProvider;
  /**
   * Per-plugin outbound mail sends allowed per rolling minute
   * (`PLUGIN_OUTBOUND_MAIL_RATE_LIMIT_PER_MINUTE`).
   */
  pluginOutboundMailRateLimitPerMinute: number;
  /**
   * Per-plugin outbound mail sends allowed per rolling day
   * (`PLUGIN_OUTBOUND_MAIL_RATE_LIMIT_PER_DAY`).
   */
  pluginOutboundMailRateLimitPerDay: number;
  /**
   * Extra recipient emails plugins may send to
   * (`PLUGIN_OUTBOUND_MAIL_RECIPIENT_ALLOWLIST`, comma-separated).
   * Instance user/admin emails are always allowed in addition to this list.
   */
  pluginOutboundMailRecipientAllowlist: string[];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serviceRoot = path.resolve(__dirname, "..");

function parseEnvLine(line: string): [string, string] | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) {
    return null;
  }

  const separatorIndex = trimmed.indexOf("=");
  if (separatorIndex < 0) {
    return null;
  }

  const key = trimmed.slice(0, separatorIndex).trim();
  const rawValue = trimmed.slice(separatorIndex + 1).trim();
  const value = rawValue.replace(/^['"]|['"]$/g, "");

  if (!key) {
    return null;
  }

  return [key, value];
}

function loadEnvFile(filename: string): void {
  const filePath = path.join(serviceRoot, filename);
  if (!existsSync(filePath)) {
    return;
  }

  const content = readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const parsed = parseEnvLine(line);
    if (!parsed) {
      continue;
    }

    const [key, value] = parsed;
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parsePort(value: string | undefined): number {
  const parsed = Number(value ?? "4000");
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    return 4000;
  }
  return parsed;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function parseNonNegativeInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }

  const normalized = value.toLowerCase().trim();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  return fallback;
}

function resolveDeployEnv(nodeEnv: NodeEnv, value: string | undefined): DeployEnv {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "dev" || normalized === "stage" || normalized === "prod") {
    return normalized;
  }
  if (nodeEnv === "production") {
    return "prod";
  }
  return "dev";
}

function parseProfileVersions(raw: string | undefined, fallback: readonly number[]): number[] {
  if (!raw || raw.trim() === "") {
    return [...fallback];
  }

  const values = raw
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
  const unique = Array.from(new Set(values)).sort((a, b) => a - b);
  return unique.length > 0 ? unique : [...fallback];
}

function parseCryptoRolloutMode(
  raw: string | undefined,
  deployEnv: DeployEnv,
): CryptoRolloutMode {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "strict" || normalized === "compat") {
    return normalized;
  }
  return getDefaultCryptoRolloutModeByEnv(deployEnv);
}

function parseCryptoRolloutState(raw: string | undefined): CryptoRolloutState {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "stop" || normalized === "resume") {
    return normalized;
  }
  return "resume";
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw || raw.trim() === "") {
    return [];
  }
  return [...new Set(raw.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean))];
}

/** Comma-separated list preserving case (origins / hostnames). */
function parseCsvPreserveCase(raw: string | undefined, fallback: string[]): string[] {
  if (!raw || raw.trim() === "") {
    return fallback;
  }
  const parsed = [
    ...new Set(raw.split(",").map((item) => item.trim()).filter(Boolean)),
  ];
  return parsed.length > 0 ? parsed : fallback;
}

function resolveEnterpriseModulesPath(explicitPath: string | undefined): string {
  const trimmed = explicitPath?.trim();
  if (trimmed) {
    return path.resolve(trimmed);
  }
  const servicesApiDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(servicesApiDir, "../../../../okkey-enterprise");
}

/**
 * Prefer an explicit env SHA (`OKKEY_GIT_SHA` for core). That value must be this
 * repository's commit for the core image — not a packaging/wrapper HEAD.
 * In local development, fall back to `git rev-parse HEAD` in the given repo so
 * the system-update UI can show a short commit without a pin.
 */
function resolveGitSha(fromEnv: string | undefined, nodeEnv: NodeEnv, repoRoot: string): string {
  const trimmed = (fromEnv ?? "").trim();
  if (trimmed) {
    return trimmed;
  }
  if (nodeEnv !== "development") {
    return "";
  }
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 2_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/** Fail-closed: sibling (or explicit) path must expose the API plugin entry. */
export function isEnterpriseBackendLoadable(enterpriseModulesPath: string): boolean {
  return existsSync(path.join(enterpriseModulesPath, "backend/api-plugin/index.ts"));
}

function parseDeploymentMode(value: string | undefined): DeploymentMode {
  const normalized = (value ?? "self_hosted").trim().toLowerCase();
  if (normalized === "saas") {
    return "saas";
  }
  if (normalized === "self_hosted" || normalized === "self-hosted") {
    return "self_hosted";
  }
  throw new Error(`OKKEY_DEPLOYMENT_MODE must be "self_hosted" or "saas", got: ${value}`);
}

/** Default sales inbox when `OKKEY_SALES_EMAIL` is unset, empty, or whitespace-only. */
export const DEFAULT_OKKEY_SALES_EMAIL = "hello@okkey.io";

/**
 * Sales inbox for plan-change / license purchase request emails (`OKKEY_SALES_EMAIL`).
 * Unset, empty, or whitespace-only values resolve to {@link DEFAULT_OKKEY_SALES_EMAIL}.
 * A non-empty value must contain `@` and be at most 320 characters.
 */
export function resolveSalesEmail(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return DEFAULT_OKKEY_SALES_EMAIL;
  }
  if (!trimmed.includes("@") || trimmed.length > 320) {
    throw new Error("OKKEY_SALES_EMAIL must be a valid email address");
  }
  return trimmed;
}

/**
 * Optional public https URL for the email logo (`EMAIL_LOGO_URL`).
 * Empty is allowed at load time; `EMAIL_HTTP_API_INLINE=url` still requires a non-empty
 * value (validated in transport assert). When set, the value is validated for any
 * `EMAIL_PROVIDER` (fail-closed) and stored as the normalized `URL.href`.
 */
export function resolveEmailLogoUrl(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return "";
  }
  const normalized = normalizeEmailLogoUrl(trimmed);
  if (!normalized) {
    throw new Error(
      "EMAIL_LOGO_URL must be an absolute public https URL without credentials or loopback hosts (e.g. https://cdn.example.com/okkey-mark.png)",
    );
  }
  return normalized;
}

const DEV_SESSION_SECRET = "dev-session-secret";
const MIN_SESSION_SECRET_LENGTH = 32;

/** Fail closed in production-like environments; never echoes the secret value. */
function assertSessionSecretStrength(secret: string): void {
  const trimmed = secret.trim();
  if (trimmed.length < MIN_SESSION_SECRET_LENGTH || trimmed === DEV_SESSION_SECRET) {
    throw new Error(
      `SESSION_SECRET (JWT_SECRET is accepted as an alias) must be set to at least ${MIN_SESSION_SECRET_LENGTH} characters and must not be the development default in production. Generate one with: openssl rand -hex 32`,
    );
  }
}

export function loadConfig(): ApiConfig {
  loadEnvFile(".env");
  loadEnvFile(".env.local");
  assertCryptoPolicyMatrix();

  const nodeEnv = (process.env.NODE_ENV ?? "development") as NodeEnv;
  const deployEnv = resolveDeployEnv(nodeEnv, process.env.DEPLOY_ENV);
  const enterpriseModulesEnv = process.env.ENTERPRISE_MODULES ?? "";
  const enterpriseModulesParsed = parseEnterpriseModulesEnv(process.env.ENTERPRISE_MODULES);
  const enterpriseModulesRequested = isEnterpriseModulesRequested(enterpriseModulesParsed);
  const enterpriseModulesUnknown = enterpriseModulesUnknownTokens(enterpriseModulesParsed);
  const enterpriseModulesPath = resolveEnterpriseModulesPath(process.env.ENTERPRISE_MODULES_PATH);
  // Env + loadable path only allow loading the plugin. Entitlements stay off until
  // the plugin confirms a verified license (enterpriseLicenseVerified).
  const enterpriseModulesEnabled =
    enterpriseModulesRequested && isEnterpriseBackendLoadable(enterpriseModulesPath);

  // SaaS deployment mode is loaded from the enterprise backend env overlay, not from Core examples.
  if (enterpriseModulesEnabled) {
    const enterpriseBackendEnvDir = path.join(enterpriseModulesPath, "backend");
    applyEnterpriseBackendEnvToProcess(loadEnterpriseBackendEnv(enterpriseBackendEnvDir));
  }

  const deploymentModeRequested = parseDeploymentMode(process.env.OKKEY_DEPLOYMENT_MODE);
  const hostedDeploymentConfirmed = false;
  const deploymentMode = effectiveDeploymentMode({
    deploymentModeRequested,
    hostedDeploymentConfirmed,
  });
  const defaultWorkspacePlanTier: PlanTier = "FREE";
  const allowedCryptoProfileVersions = parseProfileVersions(
    process.env.CRYPTO_ALLOWED_PROFILE_VERSIONS,
    getAllowedCryptoProfileVersionsByEnv(deployEnv),
  );
  const disallowedOverrideProfiles = allowedCryptoProfileVersions.filter(
    (version) => !isCryptoProfileVersionAllowedByEnv(deployEnv, version),
  );
  if (disallowedOverrideProfiles.length > 0) {
    throw new Error(
      `CRYPTO_ALLOWED_PROFILE_VERSIONS includes versions blocked by ${deployEnv} policy: ${disallowedOverrideProfiles.join(",")}`,
    );
  }
  const cryptoRolloutMode = parseCryptoRolloutMode(
    process.env.CRYPTO_ROLLOUT_MODE,
    deployEnv,
  );
  // Fail closed: compat skips capability checks. Prod must not boot in that mode.
  if (deployEnv === "prod" && cryptoRolloutMode === "compat") {
    throw new Error(
      "CRYPTO_ROLLOUT_MODE=compat is forbidden when DEPLOY_ENV=prod: compat allows every capability check. Set CRYPTO_ROLLOUT_MODE=strict (production default).",
    );
  }
  const cryptoRolloutEnabled = parseBoolean(process.env.CRYPTO_ROLLOUT_ENABLED, true);
  const cryptoRolloutState = parseCryptoRolloutState(process.env.CRYPTO_ROLLOUT_STATE);
  const cryptoRolloutStopWritePaths = parseCsvList(process.env.CRYPTO_ROLLOUT_STOP_WRITE_PATHS);
  const sessionSecret =
    process.env.SESSION_SECRET ?? process.env.JWT_SECRET ?? DEV_SESSION_SECRET;
  if (nodeEnv === "production" || deployEnv === "prod") {
    assertSessionSecretStrength(sessionSecret);
  }
  return {
    nodeEnv,
    deployEnv,
    deploymentModeRequested,
    hostedDeploymentConfirmed,
    deploymentMode,
    systemVersion:
      (process.env.OKKEY_VERSION ?? process.env.OKKEY_IMAGE_TAG ?? "").trim() || "unknown",
    gitSha: resolveGitSha(process.env.OKKEY_GIT_SHA, nodeEnv, path.resolve(serviceRoot, "..")),
    releaseTag: (process.env.OKKEY_RELEASE_TAG ?? "").trim(),
    enterpriseVersion: (process.env.OKKEY_ENTERPRISE_VERSION ?? "").trim(),
    // Only when enterprise modules are actually loaded. A sibling checkout alone
    // (or a leftover OKKEY_ENTERPRISE_GIT_SHA) must not surface an enterprise SHA.
    enterpriseGitSha: enterpriseModulesEnabled
      ? resolveGitSha(process.env.OKKEY_ENTERPRISE_GIT_SHA, nodeEnv, enterpriseModulesPath)
      : "",
    updateCoreFeedUrl: resolveCoreUpdateFeedUrl(
      process.env.OKKEY_UPDATE_CORE_FEED_URL,
      process.env.OKKEY_UPDATE_FEED_URL,
    ),
    updateEnterpriseFeedUrl: (process.env.OKKEY_UPDATE_ENTERPRISE_FEED_URL ?? "").trim(),
    enterpriseLicenseKey: (process.env.OKKEY_LICENSE_KEY ?? "").trim(),
    enterpriseLicenseVerified: false,
    enterpriseLicenseLapsed: false,
    enterpriseLicenseExpiresAt: null,
    enterpriseLicenseBuildPastUpdatesUntil: false,
    updateIsolated: parseBoolean(process.env.OKKEY_UPDATE_ISOLATED, false),
    updateAgentUrl: (process.env.OKKEY_UPDATE_AGENT_URL ?? "").trim(),
    updateAgentToken: (process.env.OKKEY_UPDATE_AGENT_TOKEN ?? "").trim(),
    updateTrustedPublicKey: resolveTrustedCorePublicKey(
      process.env[CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV],
    ),
    defaultWorkspacePlanTier,
    port: parsePort(process.env.PORT),
    logLevel: process.env.LOG_LEVEL ?? "info",
    /**
     * Comma-separated browser/desktop origins, or `*` (dev only).
     * For the Tauri desktop client include `tauri://localhost`,
     * `http://tauri.localhost`, and `https://tauri.localhost` as needed.
     */
    corsOrigin: process.env.CORS_ORIGIN ?? "*",
    databaseUrl:
      process.env.DATABASE_URL ?? "postgresql://okkey:okkey@localhost:5432/okkey",
    pgPoolConnectionTimeoutMillis: parsePositiveInt(
      process.env.PG_POOL_CONNECTION_TIMEOUT_MS,
      10_000,
    ),
    pgIdleInTransactionSessionTimeoutMs: parseNonNegativeInt(
      process.env.PG_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
      60_000,
    ),
    pgStatementTimeoutMs: parseNonNegativeInt(process.env.PG_STATEMENT_TIMEOUT_MS, 120_000),
    pgPoolKeepAlive: parseBoolean(process.env.PG_POOL_KEEPALIVE, true),
    pgPoolKeepAliveInitialDelayMillis: parseNonNegativeInt(
      process.env.PG_POOL_KEEPALIVE_INITIAL_DELAY_MS,
      10_000,
    ),
    redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
    authCodeTtlSeconds: parsePositiveInt(process.env.AUTH_CODE_TTL_SECONDS, 300),
    authResendCooldownSeconds: parsePositiveInt(
      process.env.AUTH_RESEND_COOLDOWN_SECONDS,
      60,
    ),
    authCodeMaxAttempts: parsePositiveInt(process.env.AUTH_CODE_MAX_ATTEMPTS, 5),
    authRateLimitWindowSeconds: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_WINDOW_SECONDS,
      600,
    ),
    authRateLimitStartPerEmail: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_START_PER_EMAIL,
      5,
    ),
    authRateLimitStartPerIp: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_START_PER_IP,
      10,
    ),
    invitePreviewRateLimitPerIp: parsePositiveInt(
      process.env.INVITE_PREVIEW_RATE_LIMIT_PER_IP,
      60,
    ),
    authRateLimitConfirmPerIp: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_CONFIRM_PER_IP,
      30,
    ),
    authRateLimitResendPerIp: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_RESEND_PER_IP,
      10,
    ),
    authRateLimitLoginKeyPerEmail: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_LOGIN_KEY_PER_EMAIL,
      5,
    ),
    authRateLimitLoginKeyPerIp: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_LOGIN_KEY_PER_IP,
      20,
    ),
    authRateLimitRegisterCompletePerIp: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_REGISTER_COMPLETE_PER_IP,
      10,
    ),
    authRateLimitRegisterCompletePerEmail: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_REGISTER_COMPLETE_PER_EMAIL,
      5,
    ),
    registrationAuthStateTtlSeconds: parsePositiveInt(
      process.env.REGISTRATION_AUTH_STATE_TTL_SECONDS,
      3600,
    ),
    registrationResultTtlSeconds: parsePositiveInt(
      process.env.REGISTRATION_RESULT_TTL_SECONDS,
      604800,
    ),
    registrationBootstrapSessionTtlSeconds: parsePositiveInt(
      process.env.REGISTRATION_BOOTSTRAP_SESSION_TTL_SECONDS,
      900,
    ),
    deviceApprovalTtlSeconds: parsePositiveInt(
      process.env.DEVICE_APPROVAL_TTL_SECONDS,
      600,
    ),
    sessionSecret,
    sessionTtlSeconds: parsePositiveInt(process.env.SESSION_TTL_SECONDS, 604_800),
    authPendingTwoFactorTtlSeconds: parsePositiveInt(
      process.env.AUTH_PENDING_TWO_FACTOR_TTL_SECONDS,
      600,
    ),
    totpEnrollmentTtlSeconds: parsePositiveInt(
      process.env.TOTP_ENROLLMENT_TTL_SECONDS,
      600,
    ),
    twoFactorVerifyMaxAttemptsPerState: parsePositiveInt(
      process.env.TWO_FACTOR_VERIFY_MAX_ATTEMPTS,
      5,
    ),
    twoFactorVerifyClockSteps: parsePositiveInt(
      process.env.TWO_FACTOR_VERIFY_CLOCK_STEPS,
      1,
    ),
    authRateLimitTwoFactorVerifyPerIp: parsePositiveInt(
      process.env.AUTH_RATE_LIMIT_TWO_FACTOR_VERIFY_PER_IP,
      40,
    ),
    twoFactorBackupCodesCount: parsePositiveInt(
      process.env.TWO_FACTOR_BACKUP_CODES_COUNT,
      10,
    ),
    allowHeaderUserIdAuth:
      deployEnv !== "prod" &&
      (nodeEnv !== "production" ||
        parseBoolean(process.env.ALLOW_HEADER_USER_ID_AUTH, false)),
    enterpriseModulesEnv,
    enterpriseModulesRequested,
    enterpriseModulesUnknownTokens: enterpriseModulesUnknown,
    enterpriseModulesEnabled,
    enterpriseModulesPath,
    defaultEmailLocale: process.env.EMAIL_DEFAULT_LOCALE ?? "en",
    publicAppBaseUrl: (process.env.PUBLIC_APP_URL ?? "").trim(),
    emailFrom: process.env.EMAIL_FROM ?? DEFAULT_EMAIL_FROM,
    salesEmail: resolveSalesEmail(process.env.OKKEY_SALES_EMAIL),
    emailProvider: (process.env.EMAIL_PROVIDER ?? "logger") as EmailProvider,
    emailDeliveryMode: resolveEmailDeliveryMode(nodeEnv, process.env.EMAIL_DELIVERY_MODE),
    emailDeadLetterSealSecret:
      (process.env.EMAIL_DEAD_LETTER_SEAL_KEY ?? "").trim() || sessionSecret,
    smtpHost: process.env.EMAIL_SMTP_HOST ?? "localhost",
    smtpPort: parsePositiveInt(process.env.EMAIL_SMTP_PORT, 1025),
    smtpSecure: parseBoolean(process.env.EMAIL_SMTP_SECURE, false),
    smtpUser: process.env.EMAIL_SMTP_USER ?? "",
    smtpPassword: process.env.EMAIL_SMTP_PASSWORD ?? "",
    emailApiEndpoint: process.env.EMAIL_API_ENDPOINT ?? "",
    emailApiKey: process.env.EMAIL_API_KEY ?? "",
    emailApiTimeoutMs: parsePositiveInt(process.env.EMAIL_API_TIMEOUT_MS, 10000),
    emailHttpApiInlineMode: parseEmailHttpApiInlineMode(process.env.EMAIL_HTTP_API_INLINE),
    emailLogoUrl: resolveEmailLogoUrl(process.env.EMAIL_LOGO_URL),
    sesRegion: process.env.EMAIL_SES_REGION ?? "",
    sesAccessKeyId: process.env.EMAIL_SES_ACCESS_KEY_ID ?? "",
    sesSecretAccessKey: process.env.EMAIL_SES_SECRET_ACCESS_KEY ?? "",
    sesEndpoint: (process.env.EMAIL_SES_ENDPOINT ?? "").trim(),
    sesTimeoutMs: parsePositiveInt(process.env.EMAIL_SES_TIMEOUT_MS, 10000),
    capsuleOpenRateLimitPerIp: parsePositiveInt(process.env.CAPSULE_OPEN_RATE_LIMIT_PER_IP, 60),
    capsuleRateLimitWindowSeconds: parsePositiveInt(
      process.env.CAPSULE_RATE_LIMIT_WINDOW_SECONDS,
      60,
    ),
    geoIpEnabled: parseBoolean(process.env.GEOIP_ENABLED, true),
    geoIpProvider: process.env.GEOIP_PROVIDER ?? "db-ip",
    geoIpDbPath:
      process.env.GEOIP_DB_PATH ??
      path.resolve(serviceRoot, "../../.data/geoip/city.mmdb"),
    geoIpAutoUpdate: parseBoolean(process.env.GEOIP_AUTO_UPDATE, false),
    trustedProxyHops: parseNonNegativeInt(process.env.TRUSTED_PROXY_HOPS, 0),
    webauthnRpId: (process.env.WEBAUTHN_RP_ID ?? "localhost").trim() || "localhost",
    webauthnRpName: (process.env.WEBAUTHN_RP_NAME ?? "Okkey").trim() || "Okkey",
    webauthnOrigins: parseCsvPreserveCase(
      process.env.WEBAUTHN_ORIGINS,
      ["http://localhost:5173"],
    ),
    webauthnChallengeTtlSeconds: parsePositiveInt(
      process.env.WEBAUTHN_CHALLENGE_TTL_SECONDS,
      300,
    ),
    faviconProvider: parseFaviconProvider(process.env.FAVICON_PROVIDER),
    pluginOutboundMailRateLimitPerMinute: parsePositiveInt(
      process.env.PLUGIN_OUTBOUND_MAIL_RATE_LIMIT_PER_MINUTE,
      10,
    ),
    pluginOutboundMailRateLimitPerDay: parsePositiveInt(
      process.env.PLUGIN_OUTBOUND_MAIL_RATE_LIMIT_PER_DAY,
      200,
    ),
    pluginOutboundMailRecipientAllowlist: parseCsvList(
      process.env.PLUGIN_OUTBOUND_MAIL_RECIPIENT_ALLOWLIST,
    ),
    allowedCryptoProfileVersions,
    cryptoRolloutMode,
    cryptoRolloutEnabled,
    cryptoRolloutState,
    cryptoRolloutStopWritePaths,
    snowflakeNodeId: parsePositiveInt(process.env.SNOWFLAKE_NODE_ID, 1) % 1024,
  };
}
