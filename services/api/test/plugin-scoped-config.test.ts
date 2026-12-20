import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import { createApiApp, type CreateApiAppOptions } from "../src/app.ts";
import {
  createCapsuleCrypto,
  hashApprovalToken,
  hashPassword,
  hashRecipient,
  normalizeEmail,
  signApprovalToken,
} from "../src/capsule/access-crypto.ts";
import {
  registerCapsuleAccessSettingsProvider,
  resetCapsuleAccessSettingsProviderForTests,
  type CapsuleAccessAssertOpenInput,
  type CapsuleAccessPrepareWriteInput,
} from "../src/capsule/access-settings-provider.ts";
import {
  EmailTemplateService,
  HttpApiEmailSender,
} from "../src/email/service.ts";
import type { Logger } from "../src/logger.ts";
import {
  buildPluginConfig,
  type ApiEnterprisePluginContext,
  type PluginConfig,
} from "../src/plugins/types.ts";
import {
  pickVaultSharingRuntimeConfig,
  VaultSharingService,
} from "../src/vault-sharing/service.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const logger: Logger = {
  info() {},
  warn() {},
  error() {},
};

/** Secret field names that must never appear on plugin-facing objects. */
const FORBIDDEN_SECRET_KEYS = [
  "smtpPassword",
  "emailApiKey",
  "updateAgentToken",
  "enterpriseLicenseKey",
  "sessionSecret",
  "emailDeadLetterSealSecret",
  "sesSecretAccessKey",
  "sesAccessKeyId",
  "accessKeyMaterial",
] as const;

/**
 * Fixtures for the current sessionSecret-keyed capsule-access algorithms
 * (byte-identical to okkey-enterprise backend/capsule-access/access-crypto.ts).
 */
const FIXTURE = {
  sessionSecret: "fixture-session-secret-32-bytes!!",
  email: "User@Example.COM",
  normalizedEmail: "user@example.com",
  recipientHash: "dg5rqu6Iy+hYrg5L/+ZKYtaUcVjw5842ZYqbUqz9lIk=",
  requestId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  approvalToken: "yYJGZkqNQQDUWqGvWaPP83sW6pdPhcfHentFm2nB8EE",
  approvalTokenHash: "09DyjJBXkl01ay5NGYfqWZPaxkzVYYRk4FV7Xb18Fbc",
  saltBase64: "AAAAAAAAAAAAAAAAAAAAAA==",
  password: "correct-horse",
  passwordHash: "AGKrRP0nziTmmdNLAdOVTuQUKYLOV74LnoygTXD61BQ=",
} as const;

/** Unique sentinels so a deep walk can detect any secret leakage by value. */
const SENTINELS = {
  sessionSecret: `SENTINEL_SESSION_SECRET_${randomBytes(8).toString("hex")}_min32chars!!`,
  smtpPassword: `SENTINEL_SMTP_PASSWORD_${randomBytes(8).toString("hex")}`,
  emailApiKey: `SENTINEL_EMAIL_API_KEY_${randomBytes(8).toString("hex")}`,
  updateAgentToken: `SENTINEL_UPDATE_AGENT_TOKEN_${randomBytes(8).toString("hex")}`,
  enterpriseLicenseKey: `SENTINEL_ENTERPRISE_LICENSE_${randomBytes(8).toString("hex")}`,
  emailDeadLetterSealSecret: `SENTINEL_DEAD_LETTER_SEAL_${randomBytes(8).toString("hex")}`,
  sesSecretAccessKey: `SENTINEL_SES_SECRET_${randomBytes(8).toString("hex")}`,
  sesAccessKeyId: `SENTINEL_SES_ACCESS_${randomBytes(8).toString("hex")}`,
} as const;

function pluginHostOptions(
  extras: Partial<CreateApiAppOptions> = {},
): CreateApiAppOptions {
  return {
    postgres: {
      query: async () => [],
      transaction: async (fn) => fn({ query: async () => [] }),
    } as never,
    workspacesRepository: {
      findById: async () => null,
      hasAccess: async () => false,
      create: async () => {
        throw new Error("unused");
      },
      countOwnedByUser: async () => 0,
      listByOwner: async () => [],
      listAccessibleByUser: async () => [],
    },
    ...extras,
  };
}

/**
 * Deep-walk own + prototype instance fields (including non-enumerable),
 * collecting property names and string values. Skips functions' closed-over state.
 */
function deepWalk(
  value: unknown,
  path: string,
  out: { paths: string[]; strings: string[] },
  seen: WeakSet<object>,
): void {
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value === "string") {
    out.strings.push(value);
    return;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return;
  }
  if (typeof value === "function") {
    return;
  }
  if (typeof value !== "object") {
    return;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return;
  }
  if (seen.has(value)) {
    return;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepWalk(value[i], `${path}[${i}]`, out, seen);
    }
    return;
  }

  for (const key of Reflect.ownKeys(value)) {
    const name = typeof key === "symbol" ? key.toString() : String(key);
    const nextPath = path ? `${path}.${name}` : name;
    out.paths.push(nextPath);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor?.get) {
      out.paths.push(`${nextPath}[getter]`);
      try {
        deepWalk(descriptor.get.call(value), nextPath, out, seen);
      } catch {
        // Ignore throwing getters.
      }
      continue;
    }
    try {
      deepWalk((value as Record<PropertyKey, unknown>)[key], nextPath, out, seen);
    } catch {
      // Ignore inaccessible properties.
    }
  }
}

function assertNoSecretKeys(paths: string[], label: string): void {
  for (const secretKey of FORBIDDEN_SECRET_KEYS) {
    const hits = paths.filter(
      (p) => p === secretKey || p.endsWith(`.${secretKey}`) || p.includes(`.${secretKey}.`),
    );
    assert.deepEqual(hits, [], `${label}: secret key ${secretKey} must not appear`);
  }
}

function assertNoSentinelValues(strings: string[], label: string): void {
  for (const [name, sentinel] of Object.entries(SENTINELS)) {
    const hit = strings.find((s) => s.includes(sentinel));
    assert.equal(hit, undefined, `${label}: sentinel ${name} must not appear in the plugin graph`);
  }
}

/** Same VaultSharingService construction path as services/api/src/index.ts. */
function createVaultSharingLikeIndex(
  config: ReturnType<typeof createTestApiConfig>,
): VaultSharingService {
  return new VaultSharingService({
    db: {
      query: async () => [],
      transaction: async (fn) => fn({ query: async () => [] }),
    } as never,
    vaults: {
      findById: async () => null,
      canReadVault: async () => false,
    },
    config: pickVaultSharingRuntimeConfig(config),
    log: logger,
  });
}

test("buildPluginConfig allowlists only non-secret fields", () => {
  const config = createTestApiConfig({
    sessionSecret: SENTINELS.sessionSecret,
    smtpPassword: SENTINELS.smtpPassword,
    emailApiKey: SENTINELS.emailApiKey,
    updateAgentToken: SENTINELS.updateAgentToken,
    enterpriseLicenseKey: SENTINELS.enterpriseLicenseKey,
    emailDeadLetterSealSecret: SENTINELS.emailDeadLetterSealSecret,
    sesSecretAccessKey: SENTINELS.sesSecretAccessKey,
    trustedProxyHops: 2,
    defaultEmailLocale: "ru",
    publicAppBaseUrl: "https://app.example.test",
    enterpriseModulesEnabled: true,
  });

  const pluginConfig = buildPluginConfig(config);
  const expectedKeys: (keyof PluginConfig)[] = [
    "deploymentMode",
    "deploymentModeRequested",
    "hostedDeploymentConfirmed",
    "enterpriseModulesEnabled",
    "enterpriseLicenseVerified",
    "enterpriseLicenseLapsed",
    "enterpriseLicenseExpiresAt",
    "enterpriseLicenseBuildPastUpdatesUntil",
    "publicAppBaseUrl",
    "defaultEmailLocale",
    "trustedProxyHops",
  ];
  assert.deepEqual(Object.keys(pluginConfig).sort(), [...expectedKeys].sort());

  for (const secretKey of FORBIDDEN_SECRET_KEYS) {
    assert.equal(Object.prototype.hasOwnProperty.call(pluginConfig, secretKey), false);
  }
});

test("pickVaultSharingRuntimeConfig copies only named non-secret fields", () => {
  const config = createTestApiConfig({
    sessionSecret: SENTINELS.sessionSecret,
    smtpPassword: SENTINELS.smtpPassword,
    emailApiKey: SENTINELS.emailApiKey,
    updateAgentToken: SENTINELS.updateAgentToken,
    enterpriseLicenseKey: SENTINELS.enterpriseLicenseKey,
    emailDeadLetterSealSecret: SENTINELS.emailDeadLetterSealSecret,
  });
  const picked = pickVaultSharingRuntimeConfig(config);
  assert.deepEqual(Object.keys(picked).sort(), [
    "allowedCryptoProfileVersions",
    "cryptoRolloutEnabled",
    "cryptoRolloutMode",
    "cryptoRolloutState",
    "cryptoRolloutStopWritePaths",
    "deployEnv",
  ]);
  for (const secretKey of FORBIDDEN_SECRET_KEYS) {
    assert.equal(Object.prototype.hasOwnProperty.call(picked, secretKey), false);
  }
  assert.equal(JSON.stringify(picked).includes(SENTINELS.smtpPassword), false);
});

test("capsuleCrypto fixtures match current sessionSecret algorithms", () => {
  const secret = FIXTURE.sessionSecret;
  assert.equal(normalizeEmail(FIXTURE.email), FIXTURE.normalizedEmail);
  assert.equal(hashRecipient(FIXTURE.normalizedEmail, secret), FIXTURE.recipientHash);
  assert.equal(signApprovalToken(FIXTURE.requestId, secret), FIXTURE.approvalToken);
  assert.equal(hashApprovalToken(FIXTURE.approvalToken, secret), FIXTURE.approvalTokenHash);
  assert.equal(
    hashPassword(FIXTURE.password, FIXTURE.saltBase64, secret),
    FIXTURE.passwordHash,
  );

  const crypto = createCapsuleCrypto(secret);
  assert.equal(crypto.hashRecipient(FIXTURE.normalizedEmail), FIXTURE.recipientHash);
  assert.equal(crypto.signApprovalToken(FIXTURE.requestId), FIXTURE.approvalToken);
});

test("plugin.register context with real services composition has no secret sentinels", async () => {
  const config = createTestApiConfig({
    sessionSecret: SENTINELS.sessionSecret,
    smtpPassword: SENTINELS.smtpPassword,
    emailApiKey: SENTINELS.emailApiKey,
    updateAgentToken: SENTINELS.updateAgentToken,
    enterpriseLicenseKey: SENTINELS.enterpriseLicenseKey,
    emailDeadLetterSealSecret: SENTINELS.emailDeadLetterSealSecret,
    sesSecretAccessKey: SENTINELS.sesSecretAccessKey,
    sesAccessKeyId: SENTINELS.sesAccessKeyId,
    trustedProxyHops: 1,
  });

  // Index-like composition: vault sharing gets an explicit allowlisted pick only.
  const vaultSharingService = createVaultSharingLikeIndex(config);

  // Full EmailTemplateService with a secret-bearing sender — must be projected away.
  const emailSender = new HttpApiEmailSender(
    "https://mail.example.test/send",
    SENTINELS.emailApiKey,
    5_000,
  );
  const emailTemplates = new EmailTemplateService(emailSender, {
    from: "no-reply@okkey.test",
    defaultLocale: "en",
    publicAppBaseUrl: config.publicAppBaseUrl,
  });

  let ctx: ApiEnterprisePluginContext | null = null;
  const app = createApiApp(
    config,
    logger,
    { vaultSharingService },
    {
      ...pluginHostOptions({
        emailTemplates,
        emailSender,
        enterprisePlugins: [
          {
            id: "scoped-config-sentinel-test",
            register(pluginCtx) {
              ctx = pluginCtx;
            },
          },
        ],
      }),
    },
  );
  await app.pluginsReady;
  assert.ok(ctx);
  const pluginCtx = ctx as ApiEnterprisePluginContext;

  const walked = { paths: [] as string[], strings: [] as string[] };
  deepWalk(pluginCtx, "", walked, new WeakSet());
  assertNoSecretKeys(walked.paths, "plugin.register context");
  assertNoSentinelValues(walked.strings, "plugin.register context");

  assert.equal(Object.prototype.hasOwnProperty.call(pluginCtx, "deriveKey"), false);
  assert.ok(pluginCtx.capsuleCrypto);
  assert.ok(pluginCtx.services.vaultSharingService);

  // Private config on the shared service must not retain secret keys/values.
  const sharingConfig = (pluginCtx.services.vaultSharingService as unknown as {
    config: Record<string, unknown>;
  }).config;
  assert.ok(sharingConfig);
  for (const secretKey of FORBIDDEN_SECRET_KEYS) {
    assert.equal(Object.prototype.hasOwnProperty.call(sharingConfig, secretKey), false);
  }
  assert.equal(JSON.stringify(sharingConfig).includes(SENTINELS.smtpPassword), false);
  assert.equal(JSON.stringify(sharingConfig).includes(SENTINELS.sessionSecret), false);

  // Projected emailTemplates must not expose the HttpApiEmailSender / apiKey.
  assert.ok(pluginCtx.emailTemplates);
  const templateWalk = { paths: [] as string[], strings: [] as string[] };
  deepWalk(pluginCtx.emailTemplates, "emailTemplates", templateWalk, new WeakSet());
  assertNoSentinelValues(templateWalk.strings, "emailTemplates");
  assert.equal(
    templateWalk.paths.some((p) => p.includes("apiKey") || p.includes("sender")),
    false,
  );

  // Shared PluginConfig: setters update the same object for every plugin.
  pluginCtx.setEnterpriseLicenseVerified(true);
  assert.equal(pluginCtx.config.enterpriseLicenseVerified, true);
});

test("capsuleAccessSettings provider arguments contain no secrets", async () => {
  const sessionSecret = randomBytes(32).toString("hex");
  const crypto = createCapsuleCrypto(sessionSecret);

  let prepareInput: CapsuleAccessPrepareWriteInput | null = null;
  let assertInput: CapsuleAccessAssertOpenInput | null = null;

  resetCapsuleAccessSettingsProviderForTests();
  registerCapsuleAccessSettingsProvider({
    prepareWrite: async (input) => {
      prepareInput = input;
      return {
        accessPolicy: {},
        activateAt: null,
        deactivateAt: null,
        deleteAt: null,
        maxViews: null,
        viewLimitAction: "deactivate",
        passwordAttemptLimit: null,
        approvalRequired: false,
      };
    },
    assertOpen: async (input) => {
      assertInput = input;
      return { approvalRequestId: null };
    },
  });

  const { getCapsuleAccessSettingsProvider } = await import(
    "../src/capsule/access-settings-provider.ts"
  );
  const provider = getCapsuleAccessSettingsProvider();
  assert.ok(provider);

  await provider.prepareWrite({
    mode: "create",
    actorId: "u1",
    policies: {
      allowedCapsuleTypes: ["text", "item", "file", "field"],
      forceMaxViews: 0,
      allowPassword: true,
      allowRecipients: true,
      allowApproval: true,
      allowExpiry: true,
      allowViewLimit: true,
    } as never,
    crypto,
    input: { password: "abcd" },
  });

  await provider.assertOpen({
    tx: { query: async () => [] } as never,
    capsule: {
      id: "c1",
      accessPolicy: {},
      approvalRequired: false,
      passwordAttemptLimit: null,
    },
    requestIp: "127.0.0.1",
    crypto,
    redis: {
      setIfNotExistsWithTtl: async () => true,
      incr: async () => 1,
      expire: async () => true,
      ttl: async () => 1,
    },
    passwordAttemptWindowSeconds: 60,
  });

  assert.ok(prepareInput);
  assert.ok(assertInput);

  const prepareWalk = { paths: [] as string[], strings: [] as string[] };
  deepWalk(prepareInput, "prepareWrite", prepareWalk, new WeakSet());
  assertNoSecretKeys(prepareWalk.paths, "prepareWrite input");

  const assertWalk = { paths: [] as string[], strings: [] as string[] };
  deepWalk(assertInput, "assertOpen", assertWalk, new WeakSet());
  assertNoSecretKeys(assertWalk.paths, "assertOpen input");

  resetCapsuleAccessSettingsProviderForTests();
});
