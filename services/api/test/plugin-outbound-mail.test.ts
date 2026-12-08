import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createApiApp } from "../src/app.ts";
import { deriveSmtpPasswordKey, sealSecret } from "../src/crypto/server-aes.ts";
import { wipeSecretBytes } from "../src/crypto/secret-lifecycle.ts";
import { createMemoryRateCounter } from "../src/device/approval-status-rate-limit.ts";
import {
  RuntimeEmailSender,
  type EmailMessage,
  type EmailSender,
} from "../src/email/service.ts";
import { MailSettingsService } from "../src/mail-settings/service.ts";
import type {
  MailDeliverySnapshot,
  ServerMailSettingsRow,
  ServerMailSettingsStore,
} from "../src/mail-settings/types.ts";
import {
  MemoryEmailQueueRedis,
  parseEmailJob,
  QueuedEmailSender,
  EMAIL_QUEUE_KEY,
} from "../src/email/queue.ts";
import {
  createPluginOutboundMailApi,
  notifyPluginsOutboundMailActivated,
  notifyPluginsOutboundMailDeadLettered,
  PluginOutboundMailError,
  type PluginOutboundEmailMessage,
} from "../src/plugins/outbound-mail.ts";
import {
  buildPluginWorkerContext,
  type ApiEnterprisePluginWorkerContext,
} from "../src/plugins/plugin-worker-context.ts";
import type { ApiEnterprisePlugin, ApiEnterprisePluginContext } from "../src/plugins/types.ts";
import type { QueryExecutor } from "../src/storage/postgres.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const SECRET_PASSWORD = "smtp-db-secret-do-not-leak";

class MemoryMailStore implements ServerMailSettingsStore {
  row: ServerMailSettingsRow | null = null;

  async read(): Promise<ServerMailSettingsRow | null> {
    if (!this.row) {
      return null;
    }
    return {
      ...this.row,
      smtpPasswordCiphertext: this.row.smtpPasswordCiphertext
        ? Buffer.from(this.row.smtpPasswordCiphertext)
        : null,
    };
  }

  async write(row: ServerMailSettingsRow, updatedBy: string): Promise<void> {
    this.row = {
      ...row,
      updatedBy,
      smtpPasswordCiphertext: row.smtpPasswordCiphertext
        ? Buffer.from(row.smtpPasswordCiphertext)
        : null,
    };
  }

  async claimLegacySmtpProbe(): Promise<ServerMailSettingsRow | null> {
    return null;
  }

  async markLegacySmtpVerified(): Promise<boolean> {
    return false;
  }
}

function sealPassword(sessionSecret: string, password: string): Buffer {
  const key = deriveSmtpPasswordKey(sessionSecret);
  try {
    return sealSecret(key, Buffer.from(password, "utf8"));
  } finally {
    wipeSecretBytes(key);
  }
}

function activeMailRow(config: ReturnType<typeof createTestApiConfig>): ServerMailSettingsRow {
  return {
    smtpHost: "smtp.db.example",
    smtpPort: 587,
    smtpTlsMode: "starttls",
    smtpUsername: "db-user",
    smtpPasswordCiphertext: sealPassword(config.sessionSecret, SECRET_PASSWORD),
    emailFrom: "db-from@example.com",
    publicAppUrl: "https://app.customer.example",
    smtpVerifiedAt: "2026-01-15T00:00:00.000Z",
    smtpLegacyProbedAt: "2026-01-15T00:00:00.000Z",
    updatedBy: "tester",
  };
}

function allowRecipient(email: string): (candidate: string) => Promise<{ email: string } | null> {
  const normalized = email.trim().toLowerCase();
  return async (candidate) =>
    candidate.trim().toLowerCase() === normalized ? { email: candidate } : null;
}

test("createPluginOutboundMailApi: logger provider without mail settings is inactive", async () => {
  const api = createPluginOutboundMailApi({
    config: createTestApiConfig({ emailProvider: "logger" }),
    pluginId: "test-plugin",
    fallbackFrom: "no-reply@okkey.local",
  });
  assert.equal(await api.isOutboundMailActive(), false);
});

test("createPluginOutboundMailApi: verified DB mail settings are active and send via the shared sender", async () => {
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    emailProvider: "logger",
    emailFrom: "env@example.com",
  });
  const store = new MemoryMailStore();
  store.row = activeMailRow(config);
  const mailSettings = new MailSettingsService({
    store,
    config,
    users: { findById: async () => ({ email: "owner@example.com" }) },
    workspaces: {
      findById: async () => ({ ownerId: "1" }),
      hasAccess: async () => true,
    },
  });
  assert.equal(await mailSettings.isOutboundActive(), true);

  const sent: EmailMessage[] = [];
  const smtpCalls: Array<{ host: string; from: string; password: string }> = [];
  const runtimeSender = new RuntimeEmailSender(
    {
      async send() {
        throw new Error("base logger provider must not send when DB SMTP is active");
      },
    },
    mailSettings,
    async (snapshot: MailDeliverySnapshot, message: EmailMessage) => {
      smtpCalls.push({
        host: snapshot.smtpHost,
        from: message.from,
        password: snapshot.smtpPassword,
      });
      sent.push(message);
    },
  );

  const api = createPluginOutboundMailApi({
    config,
    pluginId: "license-plugin",
    mailSettings,
    emailSender: runtimeSender,
    fallbackFrom: config.emailFrom,
    findUserByEmail: allowRecipient("recipient@example.com"),
  });

  assert.equal(await api.isOutboundMailActive(), true);
  await api.sendOutboundEmail({
    to: "recipient@example.com",
    subject: "Plugin notice",
    text: "hello",
    html: "<p>hello</p>",
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "recipient@example.com");
  assert.equal(sent[0]?.from, "db-from@example.com");
  assert.equal(sent[0]?.subject, "Plugin notice");
  assert.equal(smtpCalls[0]?.host, "smtp.db.example");
  assert.equal(smtpCalls[0]?.password, SECRET_PASSWORD);

  const dumped = JSON.stringify({ sent, apiKeys: Object.keys(api) });
  assert.equal(dumped.includes(SECRET_PASSWORD), false);
  assert.equal(dumped.includes("smtpPassword"), false);
});

test("createPluginOutboundMailApi: exposed message surface has no password fields", () => {
  const sample: PluginOutboundEmailMessage = {
    to: "a@example.com",
    subject: "s",
    text: "t",
    html: "<p>t</p>",
  };
  assert.deepEqual(Object.keys(sample).sort(), ["html", "subject", "text", "to"]);

  const sourcePath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/plugins/outbound-mail.ts",
  );
  const source = readFileSync(sourcePath, "utf8");
  const typeBlock = source.match(
    /export type PluginOutboundEmailMessage = \{[\s\S]*?\};/,
  )?.[0];
  assert.ok(typeBlock);
  assert.equal(/password/i.test(typeBlock), false);
  assert.equal(/smtp/i.test(typeBlock), false);
  assert.ok(/\btag\?:/.test(typeBlock));
});

test("createPluginOutboundMailApi: queue sender attaches pluginSource without body secrets", async () => {
  const redis = new MemoryEmailQueueRedis();
  const sender = new QueuedEmailSender(redis);
  const api = createPluginOutboundMailApi({
    config: createTestApiConfig({ emailProvider: "smtp", smtpHost: "smtp.example.com" }),
    pluginId: "license-plugin",
    emailSender: sender,
    fallbackFrom: "no-reply@okkey.local",
    findUserByEmail: allowRecipient("admin@example.com"),
  });

  await api.sendOutboundEmail({
    to: "admin@example.com",
    subject: "License reminder",
    text: "renew soon",
    html: "<p>renew soon</p>",
    tag: "reminder:7",
  });

  const job = parseEmailJob(redis.peekList(EMAIL_QUEUE_KEY)[0]!);
  assert.deepEqual(job.pluginSource, { pluginId: "license-plugin", tag: "reminder:7" });
  assert.equal(job.message.to, "admin@example.com");
  assert.equal(JSON.stringify(job.pluginSource).includes("renew soon"), false);
});

test("createPluginOutboundMailApi: hanging send is hard-timed out", async () => {
  const hang = new Promise<void>(() => {
    /* never resolves */
  });
  const emailSender: EmailSender = {
    send: async () => hang,
  };
  const api = createPluginOutboundMailApi({
    config: createTestApiConfig({ emailProvider: "smtp", smtpHost: "smtp.example.com" }),
    pluginId: "timeout-plugin",
    emailSender,
    fallbackFrom: "no-reply@okkey.local",
    sendTimeoutMs: 40,
    findUserByEmail: allowRecipient("a@example.com"),
  });
  await assert.rejects(
    () =>
      api.sendOutboundEmail({
        to: "a@example.com",
        subject: "timeout",
        text: "t",
        html: "<p>t</p>",
      }),
    (error: unknown) =>
      error instanceof Error && /timed out after/i.test(error.message),
  );
});

test("createPluginOutboundMailApi: rate limit per plugin returns typed error and sends nothing", async () => {
  const sent: EmailMessage[] = [];
  const emailSender: EmailSender = {
    async send(message) {
      sent.push(message);
    },
  };
  const counter = createMemoryRateCounter();
  const api = createPluginOutboundMailApi({
    config: createTestApiConfig({
      pluginOutboundMailRateLimitPerMinute: 2,
      pluginOutboundMailRateLimitPerDay: 100,
    }),
    pluginId: "rate-limited-plugin",
    emailSender,
    fallbackFrom: "no-reply@okkey.local",
    rateLimitCounter: counter,
    rateLimitPerMinute: 2,
    findUserByEmail: allowRecipient("admin@example.com"),
  });

  await api.sendOutboundEmail({
    to: "admin@example.com",
    subject: "one",
    text: "t",
    html: "<p>t</p>",
  });
  await api.sendOutboundEmail({
    to: "admin@example.com",
    subject: "two",
    text: "t",
    html: "<p>t</p>",
  });
  assert.equal(sent.length, 2);

  await assert.rejects(
    () =>
      api.sendOutboundEmail({
        to: "admin@example.com",
        subject: "three",
        text: "t",
        html: "<p>t</p>",
      }),
    (error: unknown) =>
      error instanceof PluginOutboundMailError &&
      error.code === "PLUGIN_OUTBOUND_MAIL_RATE_LIMITED" &&
      error.statusCode === 429,
  );
  assert.equal(sent.length, 2);

  const otherPlugin = createPluginOutboundMailApi({
    config: createTestApiConfig({
      pluginOutboundMailRateLimitPerMinute: 2,
      pluginOutboundMailRateLimitPerDay: 100,
    }),
    pluginId: "other-plugin",
    emailSender,
    fallbackFrom: "no-reply@okkey.local",
    rateLimitCounter: counter,
    rateLimitPerMinute: 2,
    findUserByEmail: allowRecipient("admin@example.com"),
  });
  await otherPlugin.sendOutboundEmail({
    to: "admin@example.com",
    subject: "other",
    text: "t",
    html: "<p>t</p>",
  });
  assert.equal(sent.length, 3);
});

test("createPluginOutboundMailApi: daily rate limit returns typed error and sends nothing", async () => {
  const sent: EmailMessage[] = [];
  const emailSender: EmailSender = {
    async send(message) {
      sent.push(message);
    },
  };
  const api = createPluginOutboundMailApi({
    config: createTestApiConfig(),
    pluginId: "daily-limited-plugin",
    emailSender,
    fallbackFrom: "no-reply@okkey.local",
    rateLimitCounter: createMemoryRateCounter(),
    rateLimitPerMinute: 100,
    rateLimitPerDay: 1,
    findUserByEmail: allowRecipient("admin@example.com"),
  });

  await api.sendOutboundEmail({
    to: "admin@example.com",
    subject: "day-one",
    text: "t",
    html: "<p>t</p>",
  });
  await assert.rejects(
    () =>
      api.sendOutboundEmail({
        to: "admin@example.com",
        subject: "day-two",
        text: "t",
        html: "<p>t</p>",
      }),
    (error: unknown) =>
      error instanceof PluginOutboundMailError &&
      error.code === "PLUGIN_OUTBOUND_MAIL_RATE_LIMITED",
  );
  assert.equal(sent.length, 1);
});

test("createPluginOutboundMailApi: recipient outside allowlist returns typed error and sends nothing", async () => {
  const sent: EmailMessage[] = [];
  const emailSender: EmailSender = {
    async send(message) {
      sent.push(message);
    },
  };
  const api = createPluginOutboundMailApi({
    config: createTestApiConfig({
      pluginOutboundMailRecipientAllowlist: ["allowed@example.com"],
    }),
    pluginId: "allowlist-plugin",
    emailSender,
    fallbackFrom: "no-reply@okkey.local",
    findUserByEmail: allowRecipient("admin@example.com"),
  });

  await assert.rejects(
    () =>
      api.sendOutboundEmail({
        to: "stranger@evil.example",
        subject: "blocked",
        text: "t",
        html: "<p>t</p>",
      }),
    (error: unknown) =>
      error instanceof PluginOutboundMailError &&
      error.code === "PLUGIN_OUTBOUND_MAIL_RECIPIENT_NOT_ALLOWED" &&
      error.statusCode === 403 &&
      !String(error.message).includes(SECRET_PASSWORD),
  );
  assert.equal(sent.length, 0);

  await api.sendOutboundEmail({
    to: "admin@example.com",
    subject: "user ok",
    text: "t",
    html: "<p>t</p>",
  });
  await api.sendOutboundEmail({
    to: "Allowed@example.com",
    subject: "allowlist ok",
    text: "t",
    html: "<p>t</p>",
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[0]?.to, "admin@example.com");
  assert.equal(sent[1]?.to, "Allowed@example.com");
});

test("notifyPluginsOutboundMailActivated: optional hook fires for plugins that define it", async () => {
  const events: string[] = [];
  const plugins: ApiEnterprisePlugin[] = [
    {
      id: "with-hook",
      register() {},
      async onOutboundMailActivated() {
        events.push("with-hook");
      },
    },
    {
      id: "without-hook",
      register() {},
    },
    {
      id: "failing-hook",
      register() {},
      async onOutboundMailActivated() {
        events.push("failing-hook-start");
        throw new Error(`smtp password was ${SECRET_PASSWORD}`);
      },
    },
    {
      id: "after-failure",
      register() {},
      async onOutboundMailActivated() {
        events.push("after-failure");
      },
    },
  ];

  const warnings: Array<{ message: string; fields: Record<string, unknown> }> = [];
  await notifyPluginsOutboundMailActivated(plugins, {
    warn(message, fields) {
      warnings.push({ message, fields: (fields ?? {}) as Record<string, unknown> });
    },
  });

  assert.deepEqual(events, ["with-hook", "failing-hook-start", "after-failure"]);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, "plugin onOutboundMailActivated failed");
  assert.equal(warnings[0]?.fields.pluginId, "failing-hook");
  assert.equal("cause" in (warnings[0]?.fields ?? {}), false);
  assert.equal(JSON.stringify(warnings).includes(SECRET_PASSWORD), false);
});

test("ApiEnterprisePluginContext wires outbound mail without exposing SMTP secrets", async () => {
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    emailProvider: "logger",
    emailFrom: "env@example.com",
  });
  const store = new MemoryMailStore();
  store.row = activeMailRow(config);
  const mailSettings = new MailSettingsService({
    store,
    config,
    users: { findById: async () => ({ email: "owner@example.com" }) },
    workspaces: {
      findById: async () => ({ ownerId: "1" }),
      hasAccess: async () => true,
    },
  });

  const sent: EmailMessage[] = [];
  const emailSender: EmailSender = {
    async send(message) {
      sent.push(message);
    },
  };

  let ctx: ApiEnterprisePluginContext | null = null;
  const app = createApiApp(
    config,
    { info() {}, warn() {}, error() {} },
    { mailSettingsService: mailSettings },
    {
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
      emailSender,
      usersFindByEmail: allowRecipient("plugin@example.com"),
      enterprisePlugins: [
        {
          id: "outbound-mail-test",
          register(pluginCtx) {
            ctx = pluginCtx;
          },
        },
      ],
    },
  );
  await app.pluginsReady;
  assert.ok(ctx);
  const pluginCtx = ctx as ApiEnterprisePluginContext;

  assert.equal(typeof pluginCtx.isOutboundMailActive, "function");
  assert.equal(typeof pluginCtx.sendOutboundEmail, "function");
  assert.equal(await pluginCtx.isOutboundMailActive(), true);

  await pluginCtx.sendOutboundEmail({
    to: "plugin@example.com",
    subject: "from context",
    text: "body",
    html: "<p>body</p>",
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.from, "db-from@example.com");
  assert.equal(sent[0]?.to, "plugin@example.com");

  await assert.rejects(
    () =>
      pluginCtx.sendOutboundEmail({
        to: "outsider@example.com",
        subject: "blocked",
        text: "body",
        html: "<p>body</p>",
      }),
    (error: unknown) =>
      error instanceof PluginOutboundMailError &&
      error.code === "PLUGIN_OUTBOUND_MAIL_RECIPIENT_NOT_ALLOWED",
  );
  assert.equal(sent.length, 1);

  const surface = JSON.stringify({
    keys: Object.keys(pluginCtx).sort(),
    proto: Object.getOwnPropertyNames(pluginCtx).sort(),
  });
  assert.equal(surface.includes("password"), false);
  assert.equal(surface.includes(SECRET_PASSWORD), false);
  assert.equal(surface.includes("smtpPassword"), false);
  assert.ok(surface.includes("isOutboundMailActive"));
  assert.ok(surface.includes("sendOutboundEmail"));
});

test("ApiEnterprisePluginContext: logger without mail settings reports inactive", async () => {
  let ctx: ApiEnterprisePluginContext | null = null;
  const app = createApiApp(
    createTestApiConfig({ emailProvider: "logger" }),
    { info() {}, warn() {}, error() {} },
    {},
    {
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
      enterprisePlugins: [
        {
          id: "outbound-mail-inactive-test",
          register(pluginCtx) {
            ctx = pluginCtx;
          },
        },
      ],
    },
  );
  await app.pluginsReady;
  assert.ok(ctx);
  assert.equal(await (ctx as ApiEnterprisePluginContext).isOutboundMailActive(), false);
});

test("ApiEnterprisePlugin.onOutboundMailActivated is optional and typed", () => {
  const withHook: ApiEnterprisePlugin = {
    id: "typed-hook",
    register() {},
    onOutboundMailActivated() {
      return undefined;
    },
  };
  const withoutHook: ApiEnterprisePlugin = {
    id: "typed-no-hook",
    register() {},
  };
  assert.equal(typeof withHook.onOutboundMailActivated, "function");
  assert.equal(withoutHook.onOutboundMailActivated, undefined);
});

test("notifyPluginsOutboundMailDeadLettered: only matching plugin hook runs and throw is contained", async () => {
  const events: string[] = [];
  const plugins: ApiEnterprisePlugin[] = [
    {
      id: "other-plugin",
      register() {},
      onOutboundMailDeadLettered() {
        events.push("other");
      },
    },
    {
      id: "license-plugin",
      register() {},
      onOutboundMailDeadLettered(event) {
        events.push(`license:${event.tag}:${event.jobId}`);
        throw new Error(`boom password=${SECRET_PASSWORD}`);
      },
    },
  ];
  const warnings: Array<{ message: string; fields: Record<string, unknown> }> = [];
  await notifyPluginsOutboundMailDeadLettered(
    plugins,
    {
      jobId: "j1",
      pluginId: "license-plugin",
      tag: "reminder:1",
      attempts: 5,
      reason: "smtp down",
    },
    {
      logger: {
        warn(message, fields) {
          warnings.push({ message, fields: (fields ?? {}) as Record<string, unknown> });
        },
      },
    },
  );
  assert.deepEqual(events, ["license:reminder:1:j1"]);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, "plugin onOutboundMailDeadLettered failed");
  assert.equal(JSON.stringify(warnings).includes(SECRET_PASSWORD), false);
});

test("worker-style dead-letter hook receives ctx and can update DB without register()", async () => {
  const sessionSecret = "worker-ctx-session-secret-do-not-leak!!";
  const smtpPassword = "worker-smtp-password-secret";
  const emailApiKey = "worker-email-api-key-secret";
  const updateAgentToken = "worker-update-agent-token-secret";
  const enterpriseLicenseKey = "worker-enterprise-license-key-secret";
  const emailDeadLetterSealSecret = "worker-dead-letter-seal-secret";
  const sesSecretAccessKey = "worker-ses-secret-access-key";

  const config = createTestApiConfig({
    sessionSecret,
    smtpPassword,
    emailApiKey,
    updateAgentToken,
    enterpriseLicenseKey,
    emailDeadLetterSealSecret,
    sesSecretAccessKey,
    publicAppBaseUrl: "https://app.worker-test.example",
    defaultEmailLocale: "en",
    enterpriseModulesEnabled: true,
  });

  const rows = new Map<string, { id: string; queued_at: string | null }>([
    ["reminder:7", { id: "reminder:7", queued_at: "2026-11-30T10:00:00.000Z" }],
  ]);
  const queries: string[] = [];
  const postgres = {
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      queries.push(sql);
      const tag = String(params[0] ?? "");
      if (/UPDATE/i.test(sql) && /queued_at/i.test(sql)) {
        const row = rows.get(tag);
        if (row) {
          row.queued_at = null;
        }
        return (row ? [row] : []) as T[];
      }
      if (/SELECT/i.test(sql)) {
        const row = rows.get(tag);
        return (row ? [row] : []) as T[];
      }
      return [] as T[];
    },
    async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
      return fn({ query: postgres.query });
    },
  };

  let registerCalled = false;
  let receivedCtx: ApiEnterprisePluginWorkerContext | undefined;
  // Mimic the worker: load plugin object and call the hook without register().
  const plugin: ApiEnterprisePlugin = {
    id: "license-plugin",
    register() {
      registerCalled = true;
    },
    async onOutboundMailDeadLettered(event, ctx) {
      receivedCtx = ctx;
      assert.ok(ctx, "worker must pass ctx");
      await ctx.postgres.query(
        "UPDATE license_reminders SET queued_at = NULL WHERE id = $1",
        [event.tag],
      );
      ctx.logger.info("cleared queued_at after dead letter", {
        tag: event.tag,
        jobId: event.jobId,
      });
    },
  };

  const logLines: Array<{ level: string; message: string; fields?: Record<string, unknown> }> = [];
  const workerCtx = buildPluginWorkerContext({
    postgres,
    logger: {
      info(message, fields) {
        logLines.push({ level: "info", message, fields });
      },
      warn(message, fields) {
        logLines.push({ level: "warn", message, fields });
      },
      error(message, fields) {
        logLines.push({ level: "error", message, fields });
      },
    },
    config,
  });

  await notifyPluginsOutboundMailDeadLettered(
    [plugin],
    {
      jobId: "job-dl-1",
      pluginId: "license-plugin",
      tag: "reminder:7",
      attempts: 5,
      reason: "smtp down",
    },
    { ctx: workerCtx },
  );

  assert.equal(registerCalled, false);
  assert.ok(receivedCtx);
  assert.equal(rows.get("reminder:7")?.queued_at, null);
  assert.ok(queries.some((sql) => /UPDATE/i.test(sql) && /queued_at/i.test(sql)));
  assert.equal(receivedCtx.config.publicAppBaseUrl, "https://app.worker-test.example");
  assert.equal(receivedCtx.config.enterpriseModulesEnabled, true);
  assert.equal(typeof receivedCtx.postgres.query, "function");
  assert.equal(typeof receivedCtx.postgres.transaction, "function");

  const ctxKeys = Object.keys(receivedCtx).sort();
  assert.deepEqual(ctxKeys, ["config", "logger", "postgres"]);
  const configKeys = Object.keys(receivedCtx.config).sort();
  assert.deepEqual(configKeys, [
    "defaultEmailLocale",
    "deploymentMode",
    "enterpriseModulesEnabled",
    "publicAppBaseUrl",
  ]);

  const dumped = JSON.stringify({
    ctx: {
      config: receivedCtx.config,
      configKeys,
      ctxKeys,
    },
    logs: logLines,
  });
  for (const secret of [
    sessionSecret,
    smtpPassword,
    emailApiKey,
    updateAgentToken,
    enterpriseLicenseKey,
    emailDeadLetterSealSecret,
    sesSecretAccessKey,
  ]) {
    assert.equal(dumped.includes(secret), false);
  }
  for (const secretKey of [
    "sessionSecret",
    "smtpPassword",
    "emailApiKey",
    "updateAgentToken",
    "enterpriseLicenseKey",
    "emailDeadLetterSealSecret",
    "sesSecretAccessKey",
  ]) {
    assert.equal(Object.prototype.hasOwnProperty.call(receivedCtx.config, secretKey), false);
    assert.equal(Object.prototype.hasOwnProperty.call(receivedCtx, secretKey), false);
  }
});
