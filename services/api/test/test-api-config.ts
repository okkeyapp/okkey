import type { ApiConfig } from "../src/config.ts";
import { effectiveDeploymentMode } from "../src/deployment-mode.ts";
import type { SessionService } from "../src/session/service.ts";
import {
  TEST_AUTH_RATE_LIMIT_REGISTER_COMPLETE_PER_EMAIL,
  TEST_AUTH_RATE_LIMIT_REGISTER_COMPLETE_PER_IP,
} from "./test-rate-limit-defaults.ts";

/** Deterministic session minting for `RegistrationService` unit tests. */
export function createMockSessionService(): Pick<SessionService, "createSession"> {
  let seq = 0;
  return {
    async createSession(userId: string, options = {}) {
      seq += 1;
      return {
        accessToken: `mock-access-token-${userId}-${seq}`,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        scope: options.scope ?? null,
      };
    },
  };
}

/** Full `ApiConfig` for route/service unit tests (no missing keys after env changes). */
export function createTestApiConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  const deploymentModeRequested =
    overrides.deploymentModeRequested ?? overrides.deploymentMode ?? "self_hosted";
  const hostedDeploymentConfirmed =
    overrides.hostedDeploymentConfirmed ??
    (overrides.deploymentModeRequested == null && deploymentModeRequested === "saas");
  const deploymentMode = effectiveDeploymentMode({
    deploymentModeRequested,
    hostedDeploymentConfirmed,
  });
  return {
    nodeEnv: "test",
    deployEnv: "dev",
    deploymentModeRequested,
    hostedDeploymentConfirmed,
    deploymentMode,
    systemVersion: "1.0.0-beta.2",
    gitSha: "",
    releaseTag: "",
    enterpriseVersion: "",
    enterpriseGitSha: "",
    updateCoreFeedUrl: "",
    updateEnterpriseFeedUrl: "",
    enterpriseLicenseKey: "",
    updateIsolated: false,
    updateAgentUrl: "",
    updateAgentToken: "",
    defaultWorkspacePlanTier: "FREE",
    enterpriseModulesEnv: "",
    enterpriseModulesRequested: false,
    enterpriseModulesUnknownTokens: [],
    enterpriseModulesEnabled: false,
    enterpriseModulesPath: "",
    enterpriseLicenseVerified: false,
    enterpriseLicenseLapsed: false,
    enterpriseLicenseExpiresAt: null,
    enterpriseLicenseBuildPastUpdatesUntil: false,
    snowflakeNodeId: 1,
    port: 4000,
    logLevel: "debug",
    corsOrigin: "*",
    databaseUrl: "",
    pgPoolConnectionTimeoutMillis: 10_000,
    pgIdleInTransactionSessionTimeoutMs: 60_000,
    pgStatementTimeoutMs: 120_000,
    pgPoolKeepAlive: true,
    pgPoolKeepAliveInitialDelayMillis: 10_000,
    redisUrl: "",
    authCodeTtlSeconds: 300,
    authResendCooldownSeconds: 60,
    authCodeMaxAttempts: 5,
    authRateLimitWindowSeconds: 600,
    authRateLimitStartPerEmail: 5,
    authRateLimitStartPerIp: 10,
    invitePreviewRateLimitPerIp: 60,
    authRateLimitConfirmPerIp: 30,
    authRateLimitResendPerIp: 10,
    authRateLimitLoginKeyPerEmail: 5,
    authRateLimitLoginKeyPerIp: 20,
    authRateLimitRegisterCompletePerIp: TEST_AUTH_RATE_LIMIT_REGISTER_COMPLETE_PER_IP,
    authRateLimitRegisterCompletePerEmail: TEST_AUTH_RATE_LIMIT_REGISTER_COMPLETE_PER_EMAIL,
    registrationAuthStateTtlSeconds: 3600,
    registrationResultTtlSeconds: 604800,
    registrationBootstrapSessionTtlSeconds: 900,
    deviceApprovalTtlSeconds: 600,
    sessionSecret: "test-session-secret-key-min-32-chars",
    sessionTtlSeconds: 3600,
    authPendingTwoFactorTtlSeconds: 600,
    totpEnrollmentTtlSeconds: 600,
    twoFactorVerifyMaxAttemptsPerState: 5,
    twoFactorVerifyClockSteps: 1,
    authRateLimitTwoFactorVerifyPerIp: 40,
    twoFactorBackupCodesCount: 10,
    allowHeaderUserIdAuth: true,
    defaultEmailLocale: "en",
    publicAppBaseUrl: "https://app.okkey.test",
    emailFrom: "no-reply@okkey.local",
    salesEmail: "sales@okkey.test",
    emailProvider: "logger",
    emailDeliveryMode: "sync",
    emailDeadLetterSealSecret: "test-email-dead-letter-seal-secret",
    smtpHost: "localhost",
    smtpPort: 1025,
    smtpSecure: false,
    smtpUser: "",
    smtpPassword: "",
    emailApiEndpoint: "",
    emailApiKey: "",
    emailApiTimeoutMs: 10_000,
    emailHttpApiInlineMode: "cid",
    emailLogoUrl: "",
    sesRegion: "",
    sesAccessKeyId: "",
    sesSecretAccessKey: "",
    sesEndpoint: "",
    sesTimeoutMs: 10_000,
    capsuleOpenRateLimitPerIp: 60,
    capsuleRateLimitWindowSeconds: 60,
    allowedCryptoProfileVersions: [2],
    cryptoRolloutMode: "compat",
    cryptoRolloutEnabled: true,
    cryptoRolloutState: "resume",
    cryptoRolloutStopWritePaths: [],
    geoIpEnabled: false,
    geoIpProvider: "db-ip",
    geoIpDbPath: "",
    geoIpAutoUpdate: false,
    trustedProxyHops: 0,
    webauthnRpId: "localhost",
    webauthnRpName: "Okkey",
    webauthnOrigins: ["http://localhost:5173"],
    webauthnChallengeTtlSeconds: 300,
    faviconProvider: "direct",
    pluginOutboundMailRateLimitPerMinute: 10,
    pluginOutboundMailRateLimitPerDay: 200,
    pluginOutboundMailRecipientAllowlist: [],
    ...overrides,
    // Keep effective mode consistent after overrides (confirmation / request win).
    deploymentModeRequested:
      overrides.deploymentModeRequested ?? overrides.deploymentMode ?? deploymentModeRequested,
    hostedDeploymentConfirmed:
      overrides.hostedDeploymentConfirmed ??
      (overrides.deploymentModeRequested == null &&
        (overrides.deploymentMode ?? deploymentModeRequested) === "saas"),
    deploymentMode: effectiveDeploymentMode({
      deploymentModeRequested:
        overrides.deploymentModeRequested ?? overrides.deploymentMode ?? deploymentModeRequested,
      hostedDeploymentConfirmed:
        overrides.hostedDeploymentConfirmed ??
        (overrides.deploymentModeRequested == null &&
          (overrides.deploymentMode ?? deploymentModeRequested) === "saas"),
    }),
  };
}

/** Fixture for a plugin-confirmed hosted instance: env requests saas and the signed token is confirmed. */
export function hostedTestConfig<T extends ApiConfig>(config: T): T {
  return {
    ...config,
    deploymentModeRequested: "saas",
    hostedDeploymentConfirmed: true,
    deploymentMode: "saas",
  };
}
