import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import { createApiApp, type CreateApiAppOptions } from "../src/app.ts";
import type { Logger } from "../src/logger.ts";
import {
  PLUGIN_DERIVE_KEY_LABELS,
  buildPluginConfig,
  derivePluginKey,
  type ApiEnterprisePluginContext,
  type PluginConfig,
} from "../src/plugins/types.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const logger: Logger = {
  info() {},
  warn() {},
  error() {},
};

/** Secret field names that must never appear on the plugin register context. */
const FORBIDDEN_SECRET_KEYS = [
  "smtpPassword",
  "emailApiKey",
  "updateAgentToken",
  "enterpriseLicenseKey",
  "sessionSecret",
  "emailDeadLetterSealSecret",
  "sesSecretAccessKey",
  "sesAccessKeyId",
] as const;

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
      // Getters that reach back to a full config would be a leak surface.
      out.push(`${path ? `${path}.` : ""}${name}[getter]`);
      continue;
    }
    try {
      collectKeysRecursive((value as Record<PropertyKey, unknown>)[key], path ? `${path}.${name}` : name, out);
    } catch {
      // Ignore inaccessible properties.
    }
  }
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
  assert.equal(pluginConfig.defaultEmailLocale, "ru");
  assert.equal(pluginConfig.publicAppBaseUrl, "https://app.example.test");
  assert.equal(pluginConfig.enterpriseModulesEnabled, true);

  for (const secretKey of FORBIDDEN_SECRET_KEYS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(pluginConfig, secretKey),
      false,
      `plugin config must not include ${secretKey}`,
    );
  }
});

test("derivePluginKey is deterministic, 32 bytes, and differs from sessionSecret", () => {
  const sessionSecret = randomBytes(32).toString("hex");
  const label = "okkey/plugin/capsule-access/v1";
  assert.equal(PLUGIN_DERIVE_KEY_LABELS[label], 32);

  const a = derivePluginKey(sessionSecret, label);
  const b = derivePluginKey(sessionSecret, label);
  assert.equal(a.length, 32);
  assert.ok(a.equals(b));
  assert.notEqual(a.toString("utf8"), sessionSecret);
  assert.notEqual(a.toString("hex"), sessionSecret);
  assert.notEqual(a.toString("base64"), sessionSecret);
  // Derived material must not equal the UTF-8 bytes of the secret.
  assert.equal(a.equals(Buffer.from(sessionSecret, "utf8")), false);

  const other = derivePluginKey(randomBytes(32).toString("hex"), label);
  assert.equal(a.equals(other), false);
});

test("plugin.register context has no secret keys and exposes deriveKey", async () => {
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
  for (const secretKey of FORBIDDEN_SECRET_KEYS) {
    const hits = paths.filter(
      (p) => p === secretKey || p.endsWith(`.${secretKey}`) || p.includes(`.${secretKey}.`),
    );
    assert.deepEqual(hits, [], `secret key ${secretKey} must not appear on plugin context`);
  }
  assert.equal(
    paths.some((p) => p.includes("[getter]")),
    false,
    "plugin context must not expose getters that could reach full config",
  );

  assert.equal(typeof pluginCtx.deriveKey, "function");
  const key = pluginCtx.deriveKey("okkey/plugin/capsule-access/v1");
  assert.equal(key.length, 32);
  assert.ok(key.equals(derivePluginKey(sessionSecret, "okkey/plugin/capsule-access/v1")));
  assert.equal(key.equals(Buffer.from(sessionSecret, "utf8")), false);

  // Scoped config surface.
  assert.equal(pluginCtx.config.trustedProxyHops, 1);
  assert.equal(
    Object.prototype.hasOwnProperty.call(pluginCtx.config, "sessionSecret"),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(pluginCtx.config, "smtpPassword"),
    false,
  );

  // Setters keep pluginConfig in sync without re-exposing secrets.
  pluginCtx.setEnterpriseLicenseVerified(true);
  assert.equal(pluginCtx.config.enterpriseLicenseVerified, true);
  assert.equal(pluginCtx.config.enterpriseLicenseLapsed, false);
  pluginCtx.setEnterpriseLicenseLapsed(true);
  assert.equal(pluginCtx.config.enterpriseLicenseLapsed, true);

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

  assert.throws(() => pluginCtx.deriveKey("okkey/plugin/unknown/v1" as never));

  // Outbound mail surface is methods only (full ApiConfig stays in a private closure).
  assert.equal(typeof pluginCtx.isOutboundMailActive, "function");
  assert.equal(typeof pluginCtx.sendOutboundEmail, "function");
  assert.equal(
    Object.prototype.hasOwnProperty.call(pluginCtx, "emailSender"),
    false,
  );

  // emailTemplates on the context is a Pick of send helpers, not a config carrier.
  if (pluginCtx.emailTemplates) {
    const templateKeys = Object.keys(pluginCtx.emailTemplates);
    for (const secretKey of FORBIDDEN_SECRET_KEYS) {
      assert.equal(templateKeys.includes(secretKey), false);
    }
  }
});

test("capsule accessKeyMaterial matches deriveKey hex and is not sessionSecret", () => {
  const sessionSecret = randomBytes(32).toString("hex");
  const material = derivePluginKey(
    sessionSecret,
    "okkey/plugin/capsule-access/v1",
  ).toString("hex");
  assert.equal(material.length, 64);
  assert.notEqual(material, sessionSecret);
  assert.equal(
    material,
    derivePluginKey(sessionSecret, "okkey/plugin/capsule-access/v1").toString("hex"),
  );
});
