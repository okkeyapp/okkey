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
import type { Logger } from "../src/logger.ts";
import {
  buildPluginConfig,
  type ApiEnterprisePluginContext,
  type PluginConfig,
} from "../src/plugins/types.ts";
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

function collectKeysRecursive(value: unknown, path: string, out: string[]): void {
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value !== "object") {
    return;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return;
  }
  if (typeof value === "function") {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectKeysRecursive(value[i], `${path}[${i}]`, out);
    }
    return;
  }
  for (const key of Reflect.ownKeys(value as object)) {
    const name = typeof key === "symbol" ? key.toString() : String(key);
    out.push(path ? `${path}.${name}` : name);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor?.get) {
      out.push(`${path ? `${path}.` : ""}${name}[getter]`);
      continue;
    }
    try {
      collectKeysRecursive(
        (value as Record<PropertyKey, unknown>)[key],
        path ? `${path}.${name}` : name,
        out,
      );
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
  assert.equal(
    paths.some((p) => p.includes("[getter]")),
    false,
    `${label}: must not expose getters that could reach full config`,
  );
}

test("buildPluginConfig allowlists only non-secret fields", () => {
  const sessionSecret = randomBytes(32).toString("hex");
  const config = createTestApiConfig({
    sessionSecret,
    smtpPassword: randomBytes(16).toString("hex"),
    emailApiKey: randomBytes(16).toString("hex"),
    updateAgentToken: randomBytes(16).toString("hex"),
    enterpriseLicenseKey: randomBytes(16).toString("hex"),
    emailDeadLetterSealSecret: randomBytes(16).toString("hex"),
    sesSecretAccessKey: randomBytes(16).toString("hex"),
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
    "publicAppBaseUrl",
    "defaultEmailLocale",
    "trustedProxyHops",
  ];
  assert.deepEqual(Object.keys(pluginConfig).sort(), [...expectedKeys].sort());
  assert.equal(pluginConfig.trustedProxyHops, 2);

  for (const secretKey of FORBIDDEN_SECRET_KEYS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(pluginConfig, secretKey),
      false,
      `plugin config must not include ${secretKey}`,
    );
  }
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
  assert.equal(crypto.normalizeEmail(FIXTURE.email), FIXTURE.normalizedEmail);
  assert.equal(crypto.hashRecipient(FIXTURE.normalizedEmail), FIXTURE.recipientHash);
  assert.equal(crypto.signApprovalToken(FIXTURE.requestId), FIXTURE.approvalToken);
  assert.equal(crypto.hashApprovalToken(FIXTURE.approvalToken), FIXTURE.approvalTokenHash);
  assert.equal(
    crypto.hashPassword(FIXTURE.password, FIXTURE.saltBase64),
    FIXTURE.passwordHash,
  );
  assert.equal(crypto.passwordsMatch(FIXTURE.passwordHash, FIXTURE.passwordHash), true);
  assert.equal(crypto.passwordsMatch(FIXTURE.passwordHash, FIXTURE.recipientHash), false);

  const policy = crypto.buildPasswordPolicy(FIXTURE.password);
  assert.equal(policy.kdf, "scrypt-v1");
  assert.ok(policy.salt.length > 0);
  assert.ok(
    crypto.passwordsMatch(policy.hash, crypto.hashPassword(FIXTURE.password, policy.salt)),
  );
});

test("plugin.register context has capsuleCrypto and no secret keys", async () => {
  const sessionSecret = randomBytes(32).toString("hex");
  const smtpPassword = randomBytes(16).toString("hex");
  const emailApiKey = randomBytes(16).toString("hex");
  const updateAgentToken = randomBytes(16).toString("hex");
  const enterpriseLicenseKey = randomBytes(16).toString("hex");
  const emailDeadLetterSealSecret = randomBytes(16).toString("hex");

  const config = createTestApiConfig({
    sessionSecret,
    smtpPassword,
    emailApiKey,
    updateAgentToken,
    enterpriseLicenseKey,
    emailDeadLetterSealSecret,
    sesSecretAccessKey: randomBytes(16).toString("hex"),
    trustedProxyHops: 1,
  });

  let ctx: ApiEnterprisePluginContext | null = null;
  const app = createApiApp(config, logger, {}, {
    ...pluginHostOptions({
      enterprisePlugins: [
        {
          id: "scoped-config-test",
          register(pluginCtx) {
            ctx = pluginCtx;
          },
        },
      ],
    }),
  });
  await app.pluginsReady;
  assert.ok(ctx);
  const pluginCtx = ctx as ApiEnterprisePluginContext;

  const paths: string[] = [];
  collectKeysRecursive(pluginCtx, "", paths);
  assertNoSecretKeys(paths, "plugin.register context");

  assert.equal(
    Object.prototype.hasOwnProperty.call(pluginCtx, "deriveKey"),
    false,
  );
  assert.ok(pluginCtx.capsuleCrypto);
  assert.deepEqual(Object.keys(pluginCtx.capsuleCrypto).sort(), [
    "buildPasswordPolicy",
    "hashApprovalToken",
    "hashPassword",
    "hashRecipient",
    "normalizeEmail",
    "passwordsMatch",
    "signApprovalToken",
  ]);

  const cryptoPaths: string[] = [];
  collectKeysRecursive(pluginCtx.capsuleCrypto, "capsuleCrypto", cryptoPaths);
  assertNoSecretKeys(cryptoPaths, "ctx.capsuleCrypto");

  const email = normalizeEmail("bound@example.com");
  assert.equal(
    pluginCtx.capsuleCrypto.hashRecipient(email),
    hashRecipient(email, sessionSecret),
  );
  assert.equal(
    pluginCtx.capsuleCrypto.signApprovalToken("req-1"),
    signApprovalToken("req-1", sessionSecret),
  );

  assert.equal(pluginCtx.config.trustedProxyHops, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(pluginCtx.config, "sessionSecret"), false);

  pluginCtx.setEnterpriseLicenseVerified(true);
  assert.equal(pluginCtx.config.enterpriseLicenseVerified, true);

  const configJson = JSON.stringify(pluginCtx.config);
  for (const secret of [
    sessionSecret,
    smtpPassword,
    emailApiKey,
    updateAgentToken,
    enterpriseLicenseKey,
    emailDeadLetterSealSecret,
  ]) {
    assert.equal(configJson.includes(secret), false);
  }

  assert.equal(typeof pluginCtx.isOutboundMailActive, "function");
  assert.equal(typeof pluginCtx.sendOutboundEmail, "function");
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

  const preparePaths: string[] = [];
  collectKeysRecursive(prepareInput, "prepareWrite", preparePaths);
  assertNoSecretKeys(preparePaths, "prepareWrite input");
  assert.equal(Object.prototype.hasOwnProperty.call(prepareInput, "sessionSecret"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(prepareInput, "accessKeyMaterial"), false);
  assert.equal(typeof prepareInput.crypto.hashRecipient, "function");

  const assertPaths: string[] = [];
  collectKeysRecursive(assertInput, "assertOpen", assertPaths);
  assertNoSecretKeys(assertPaths, "assertOpen input");
  assert.equal(Object.prototype.hasOwnProperty.call(assertInput, "sessionSecret"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(assertInput, "accessKeyMaterial"), false);
  assert.equal(typeof assertInput.crypto.signApprovalToken, "function");

  // Values produced via provider crypto stay consistent with the session secret.
  assert.equal(
    prepareInput.crypto.hashRecipient(FIXTURE.normalizedEmail),
    hashRecipient(FIXTURE.normalizedEmail, sessionSecret),
  );

  resetCapsuleAccessSettingsProviderForTests();
});
