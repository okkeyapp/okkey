import test from "node:test";
import assert from "node:assert/strict";
import {
  EmailTemplateError,
  isRetryableEmailSendFailure,
} from "../src/email/errors.ts";
import {
  EMAIL_DEAD_KEY,
  EMAIL_DELAYED_KEY,
  EMAIL_QUEUE_KEY,
  MemoryEmailQueueRedis,
  QueuedEmailSender,
  computeEmailRetryDelayMs,
  parseEmailJob,
  resolveDeadLetterSealKey,
  resolveEmailDeliveryMode,
  serializeEmailJob,
  startEmailQueueConsumer,
  type EmailJob,
  type EmailQueueConsumerDeps,
} from "../src/email/queue.ts";
/** Minimal message shape (avoid importing email/service.ts → @okkey/email-templates). */
type EmailMessage = {
  to: string;
  from: string;
  subject: string;
  text: string;
  html: string;
  authCodeLog?: { code: string; expiresAt: string };
};

type EmailSender = {
  send(message: EmailMessage): Promise<void>;
};

const sampleMessage: EmailMessage = {
  to: "user@example.com",
  from: "no-reply@okkey.local",
  subject: "Hello",
  text: "body",
  html: "<p>body</p>",
};

const TEST_SEAL_KEY = resolveDeadLetterSealKey("unit-test-email-dead-letter-seal");

function startTestConsumer(
  deps: Omit<EmailQueueConsumerDeps, "deadLetterSealKey" | "logger"> &
    Partial<Pick<EmailQueueConsumerDeps, "logger" | "deadLetterSealKey">>,
) {
  return startEmailQueueConsumer({
    logger: { info() {}, warn() {}, error() {} },
    deadLetterSealKey: TEST_SEAL_KEY,
    ...deps,
  });
}

function transportErrorWithStatus(status: number, message: string): EmailTemplateError {
  return new EmailTemplateError("EMAIL_TRANSPORT_ERROR", message, { status });
}

test("resolveDeadLetterSealKey is stable for the same secret", () => {
  const a = resolveDeadLetterSealKey("same-secret");
  const b = resolveDeadLetterSealKey("same-secret");
  assert.equal(a.equals(b), true);
  assert.equal(a.length, 32);
  assert.equal(resolveDeadLetterSealKey("other-secret").equals(a), false);
});

test("resolveEmailDeliveryMode defaults queue in production, sync elsewhere", () => {
  assert.equal(resolveEmailDeliveryMode("production", undefined), "queue");
  assert.equal(resolveEmailDeliveryMode("development", undefined), "sync");
  assert.equal(resolveEmailDeliveryMode("test", undefined), "sync");
  assert.equal(resolveEmailDeliveryMode("production", "sync"), "sync");
  assert.equal(resolveEmailDeliveryMode("development", "queue"), "queue");
});

test("computeEmailRetryDelayMs exponential backoff with cap", () => {
  assert.equal(computeEmailRetryDelayMs(1, { backoffBaseMs: 1000, maxBackoffMs: 10_000 }), 1000);
  assert.equal(computeEmailRetryDelayMs(2, { backoffBaseMs: 1000, maxBackoffMs: 10_000 }), 2000);
  assert.equal(computeEmailRetryDelayMs(5, { backoffBaseMs: 1000, maxBackoffMs: 10_000 }), 10_000);
});

test("isRetryableEmailSendFailure treats permanent 4xx as non-retryable", () => {
  assert.equal(isRetryableEmailSendFailure(new Error("smtp down")), true);
  assert.equal(
    isRetryableEmailSendFailure(transportErrorWithStatus(400, "email api send failed: status 400")),
    false,
  );
  assert.equal(
    isRetryableEmailSendFailure(transportErrorWithStatus(403, "ses send failed: status 403")),
    false,
  );
  assert.equal(
    isRetryableEmailSendFailure(transportErrorWithStatus(429, "email api send failed: status 429")),
    true,
  );
  assert.equal(
    isRetryableEmailSendFailure(transportErrorWithStatus(500, "ses send failed: status 500")),
    true,
  );
  assert.equal(
    isRetryableEmailSendFailure(
      new EmailTemplateError("EMAIL_TRANSPORT_ERROR", "network blip", { cause: "ECONNRESET" }),
    ),
    true,
  );
});

test("QueuedEmailSender pushes serialized jobs to Redis list", async () => {
  const redis = new MemoryEmailQueueRedis();
  const sender = new QueuedEmailSender(redis);
  await sender.send(sampleMessage);
  const queued = redis.peekList(EMAIL_QUEUE_KEY);
  assert.equal(queued.length, 1);
  const job = parseEmailJob(queued[0]!);
  assert.equal(job.message.to, sampleMessage.to);
  assert.equal(job.attempts, 0);
  assert.ok(job.id.length > 0);
});

test("QueuedEmailSender and consumer log redacted subjects", async () => {
  const redis = new MemoryEmailQueueRedis();
  const entries: Array<{ message: string; extra: Record<string, unknown> }> = [];
  const logger = {
    info(message: string, extra?: Record<string, unknown>) {
      entries.push({ message, extra: extra ?? {} });
    },
    warn() {},
    error() {},
  };
  const codeSubject = "146805 is your Okkey email change code";
  const message: EmailMessage = {
    ...sampleMessage,
    subject: codeSubject,
  };
  await new QueuedEmailSender(redis, logger).send(message);
  const queuedRaw = redis.peekList(EMAIL_QUEUE_KEY)[0]!;
  assert.equal(parseEmailJob(queuedRaw).message.subject, codeSubject);

  const enqueued = entries.find((e) => e.message === "email enqueued");
  assert.ok(enqueued);
  assert.equal(enqueued.extra.subject, "****** is your Okkey email change code");
  assert.equal(JSON.stringify(enqueued.extra).includes("146805"), false);

  const transport: EmailSender = {
    async send() {},
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger,
    pollTimeoutSeconds: 1,
  });
  for (let i = 0; i < 40 && !entries.some((e) => e.message === "email job sent"); i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await consumer.stop();

  const sent = entries.find((e) => e.message === "email job sent");
  assert.ok(sent);
  assert.equal(sent.extra.subject, "****** is your Okkey email change code");
  assert.equal(JSON.stringify(sent.extra).includes("146805"), false);
});

test("email queue consumer sends via transport and clears queue", async () => {
  const redis = new MemoryEmailQueueRedis();
  const sent: EmailMessage[] = [];
  const transport: EmailSender = {
    async send(message) {
      sent.push(message);
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
  });

  await new QueuedEmailSender(redis).send(sampleMessage);

  for (let i = 0; i < 40 && sent.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await consumer.stop();

  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, sampleMessage.to);
  assert.equal(redis.peekList(EMAIL_QUEUE_KEY).length, 0);
});

test("email queue consumer retries then dead-letters", async () => {
  const redis = new MemoryEmailQueueRedis();
  let calls = 0;
  const transport: EmailSender = {
    async send() {
      calls += 1;
      throw new Error("smtp down");
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 2, backoffBaseMs: 1, maxBackoffMs: 1 },
  });

  const job: EmailJob = {
    id: "job-1",
    createdAt: new Date().toISOString(),
    attempts: 0,
    message: sampleMessage,
  };
  await redis.lPush(EMAIL_QUEUE_KEY, serializeEmailJob(job));

  for (let i = 0; i < 80 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    // Promote delayed immediately for the test by moving zset members with score in the past.
    // Consumer promotes on each loop; with 1ms backoff this should finish quickly.
    await new Promise((r) => setTimeout(r, 20));
  }
  await consumer.stop();

  assert.ok(calls >= 2);
  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
  const dead = parseEmailJob(redis.peekList(EMAIL_DEAD_KEY)[0]!);
  assert.equal(dead.attempts, 2);
  assert.match(dead.lastError ?? "", /smtp down/);
  assert.equal(redis.peekList(EMAIL_QUEUE_KEY).length, 0);
  // delayed should be empty after dead-letter
  const delayed = await redis.zRangeByScore(EMAIL_DELAYED_KEY, 0, Number.MAX_SAFE_INTEGER, 10);
  assert.equal(delayed.length, 0);
});


test("email queue dead-letter redacts verification code and seals delivery for requeue", async () => {
  const redis = new MemoryEmailQueueRedis();
  const transport: EmailSender = {
    async send() {
      throw transportErrorWithStatus(400, "email api send failed: status 400");
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 5, backoffBaseMs: 1, maxBackoffMs: 1 },
  });

  const code = "109836";
  const codeSubject = `${code} is your Okkey email change code`;
  const job: EmailJob = {
    id: "job-dlq-subject",
    createdAt: new Date().toISOString(),
    attempts: 0,
    message: {
      ...sampleMessage,
      subject: codeSubject,
      text: `code body ${code}`,
      html: `<p>${code}</p>`,
    },
  };
  await redis.lPush(EMAIL_QUEUE_KEY, serializeEmailJob(job));

  for (let i = 0; i < 40 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await consumer.stop();

  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
  const deadRaw = redis.peekList(EMAIL_DEAD_KEY)[0]!;
  assert.equal(deadRaw.includes(code), false);
  const dead = parseEmailJob(deadRaw);
  assert.equal(dead.message.subject, "****** is your Okkey email change code");
  assert.equal(dead.message.text, "code body ******");
  assert.equal(dead.message.html, "<p>******</p>");
  assert.ok(dead.sealedDelivery);
  assert.equal(dead.sealedDelivery.includes(code), false);
});

test("requeued dead-letter job unseals and sends the original verification code", async () => {
  const redis = new MemoryEmailQueueRedis();
  const failing: EmailSender = {
    async send() {
      throw transportErrorWithStatus(400, "email api send failed: status 400");
    },
  };
  const failConsumer = startTestConsumer({
    redis,
    transport: failing,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 5, backoffBaseMs: 1, maxBackoffMs: 1 },
  });

  const code = "582917";
  const original: EmailMessage = {
    ...sampleMessage,
    subject: `${code} is your Okkey sign-in code`,
    text: `Your Okkey verification code is ${code}.`,
    html: `<strong>${code}</strong>`,
    authCodeLog: { code, expiresAt: "2026-01-01T00:05:00.000Z" },
  };
  await redis.lPush(
    EMAIL_QUEUE_KEY,
    serializeEmailJob({
      id: "job-dlq-requeue",
      createdAt: new Date().toISOString(),
      attempts: 0,
      message: original,
    }),
  );

  for (let i = 0; i < 40 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await failConsumer.stop();

  const deadRaw = redis.peekList(EMAIL_DEAD_KEY)[0]!;
  assert.equal(deadRaw.includes(code), false);

  const sent: EmailMessage[] = [];
  const okTransport: EmailSender = {
    async send(message) {
      sent.push(message);
    },
  };
  const okConsumer = startTestConsumer({
    redis,
    transport: okTransport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
  });
  // Ops resend: LPUSH the dead-letter JSON onto the live queue without LREM.
  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
  await redis.lPush(EMAIL_QUEUE_KEY, deadRaw!);

  for (let i = 0; i < 40 && sent.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await okConsumer.stop();

  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.subject, original.subject);
  assert.equal(sent[0]!.text, original.text);
  assert.equal(sent[0]!.html, original.html);
  assert.equal(sent[0]!.authCodeLog?.code, code);
  assert.equal(sent[0]!.authCodeLog?.expiresAt, "2026-01-01T00:05:00.000Z");
  // Successful send removes the matching DLQ copy automatically.
  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 0);
});

test("email queue dead-letter lastError includes transport cause", async () => {
  const redis = new MemoryEmailQueueRedis();
  const transport: EmailSender = {
    async send() {
      throw new EmailTemplateError("EMAIL_TRANSPORT_ERROR", "smtp send failed", {
        cause: "connect ECONNREFUSED 127.0.0.1:4019",
      });
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 1, backoffBaseMs: 1, maxBackoffMs: 1 },
  });

  const job: EmailJob = {
    id: "job-cause",
    createdAt: new Date().toISOString(),
    attempts: 0,
    message: sampleMessage,
  };
  await redis.lPush(EMAIL_QUEUE_KEY, serializeEmailJob(job));

  for (let i = 0; i < 80 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 20));
  }
  await consumer.stop();

  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
  const dead = parseEmailJob(redis.peekList(EMAIL_DEAD_KEY)[0]!);
  assert.match(dead.lastError ?? "", /smtp send failed/);
  assert.match(dead.lastError ?? "", /ECONNREFUSED 127\.0\.0\.1:4019/);
});

test("email queue consumer dead-letters permanent HTTP 4xx without retry", async () => {
  const redis = new MemoryEmailQueueRedis();
  let calls = 0;
  const transport: EmailSender = {
    async send() {
      calls += 1;
      throw transportErrorWithStatus(403, "ses send failed: status 403");
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 5, backoffBaseMs: 1, maxBackoffMs: 1 },
  });

  const job: EmailJob = {
    id: "job-4xx",
    createdAt: new Date().toISOString(),
    attempts: 0,
    message: sampleMessage,
  };
  await redis.lPush(EMAIL_QUEUE_KEY, serializeEmailJob(job));

  for (let i = 0; i < 40 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await consumer.stop();

  assert.equal(calls, 1);
  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
  const dead = parseEmailJob(redis.peekList(EMAIL_DEAD_KEY)[0]!);
  assert.equal(dead.attempts, 1);
  assert.match(dead.lastError ?? "", /status 403/);
  const delayed = await redis.zRangeByScore(EMAIL_DELAYED_KEY, 0, Number.MAX_SAFE_INTEGER, 10);
  assert.equal(delayed.length, 0);
});

test("email queue consumer still retries HTTP 429", async () => {
  const redis = new MemoryEmailQueueRedis();
  let calls = 0;
  const transport: EmailSender = {
    async send() {
      calls += 1;
      throw transportErrorWithStatus(429, "email api send failed: status 429");
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 2, backoffBaseMs: 1, maxBackoffMs: 1 },
  });

  const job: EmailJob = {
    id: "job-429",
    createdAt: new Date().toISOString(),
    attempts: 0,
    message: sampleMessage,
  };
  await redis.lPush(EMAIL_QUEUE_KEY, serializeEmailJob(job));

  for (let i = 0; i < 80 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 20));
  }
  await consumer.stop();

  assert.ok(calls >= 2);
  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
  const dead = parseEmailJob(redis.peekList(EMAIL_DEAD_KEY)[0]!);
  assert.equal(dead.attempts, 2);
  assert.match(dead.lastError ?? "", /status 429/);
});

test("QueuedEmailSender stores sanitized pluginSource on the job", async () => {
  const redis = new MemoryEmailQueueRedis();
  const sender = new QueuedEmailSender(redis);
  await sender.send(sampleMessage, {
    pluginSource: { pluginId: "license-plugin", tag: "reminder:42" },
  });
  const job = parseEmailJob(redis.peekList(EMAIL_QUEUE_KEY)[0]!);
  assert.deepEqual(job.pluginSource, { pluginId: "license-plugin", tag: "reminder:42" });
});

test("email queue dead-letters plugin job and calls hook once with tag", async () => {
  const redis = new MemoryEmailQueueRedis();
  const events: Array<Record<string, unknown>> = [];
  const transport: EmailSender = {
    async send() {
      throw new Error("smtp down password=secret-do-not-leak");
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 1, backoffBaseMs: 1, maxBackoffMs: 1 },
    onPluginOutboundMailDeadLettered: (event) => {
      events.push({ ...event });
    },
  });

  const job: EmailJob = {
    id: "plugin-job-1",
    createdAt: new Date().toISOString(),
    attempts: 0,
    message: sampleMessage,
    pluginSource: { pluginId: "license-plugin", tag: "reminder:99" },
  };
  await redis.lPush(EMAIL_QUEUE_KEY, serializeEmailJob(job));

  for (let i = 0; i < 40 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await consumer.stop();

  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
  const dead = parseEmailJob(redis.peekList(EMAIL_DEAD_KEY)[0]!);
  assert.deepEqual(dead.pluginSource, { pluginId: "license-plugin", tag: "reminder:99" });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.jobId, "plugin-job-1");
  assert.equal(events[0]?.pluginId, "license-plugin");
  assert.equal(events[0]?.tag, "reminder:99");
  assert.equal(events[0]?.attempts, 1);
  assert.equal(typeof events[0]?.reason, "string");
  assert.equal(String(events[0]?.reason).includes("secret-do-not-leak"), false);
  assert.equal(JSON.stringify(events).includes(sampleMessage.html), false);
  assert.equal(JSON.stringify(events).includes(sampleMessage.text), false);
});

test("email queue dead-letters core job without calling plugin hook", async () => {
  const redis = new MemoryEmailQueueRedis();
  let hookCalls = 0;
  const transport: EmailSender = {
    async send() {
      throw new Error("smtp down");
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 1, backoffBaseMs: 1, maxBackoffMs: 1 },
    onPluginOutboundMailDeadLettered: () => {
      hookCalls += 1;
    },
  });

  await redis.lPush(
    EMAIL_QUEUE_KEY,
    serializeEmailJob({
      id: "core-job-1",
      createdAt: new Date().toISOString(),
      attempts: 0,
      message: sampleMessage,
    }),
  );

  for (let i = 0; i < 40 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await consumer.stop();

  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
  assert.equal(hookCalls, 0);
});

test("email queue worker path: dead-letter passes worker ctx without register()", async () => {
  const redis = new MemoryEmailQueueRedis();
  const rows = new Map<string, string | null>([["reminder:3", "2026-11-30T09:00:00.000Z"]]);
  let registerCalled = false;
  let sawCtx = false;

  const { buildPluginWorkerContext } = await import("../src/plugins/plugin-worker-context.ts");
  const { notifyPluginsOutboundMailDeadLettered } = await import(
    "../src/plugins/outbound-mail.ts"
  );
  const { createTestApiConfig } = await import("./test-api-config.ts");

  const plugin = {
    id: "license-plugin",
    register() {
      registerCalled = true;
    },
    async onOutboundMailDeadLettered(
      event: { tag?: string },
      ctx?: {
        postgres: { query: (sql: string, params?: unknown[]) => Promise<unknown[]> };
        config: Record<string, unknown>;
      },
    ) {
      assert.ok(ctx);
      sawCtx = true;
      assert.equal(Object.prototype.hasOwnProperty.call(ctx.config, "sessionSecret"), false);
      assert.equal(Object.prototype.hasOwnProperty.call(ctx.config, "smtpPassword"), false);
      await ctx.postgres.query("UPDATE reminders SET queued_at = NULL WHERE id = $1", [
        event.tag,
      ]);
    },
  };

  const config = createTestApiConfig({
    sessionSecret: "queue-worker-session-secret-value",
    smtpPassword: "queue-worker-smtp-password",
  });
  const workerCtx = buildPluginWorkerContext({
    postgres: {
      async query(sql: string, params: unknown[] = []) {
        if (/UPDATE/i.test(sql) && params[0]) {
          rows.set(String(params[0]), null);
        }
        return [];
      },
      async transaction(fn) {
        return fn({ query: async () => [] });
      },
    },
    logger: { info() {}, warn() {}, error() {} },
    config,
  });

  const transport: EmailSender = {
    async send() {
      throw new Error("smtp down");
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: { info() {}, warn() {}, error() {} },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 1, backoffBaseMs: 1, maxBackoffMs: 1 },
    onPluginOutboundMailDeadLettered: (event) =>
      notifyPluginsOutboundMailDeadLettered([plugin], event, { ctx: workerCtx }),
  });

  await redis.lPush(
    EMAIL_QUEUE_KEY,
    serializeEmailJob({
      id: "plugin-job-ctx",
      createdAt: new Date().toISOString(),
      attempts: 0,
      message: sampleMessage,
      pluginSource: { pluginId: "license-plugin", tag: "reminder:3" },
    }),
  );

  for (let i = 0; i < 40 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await consumer.stop();

  assert.equal(registerCalled, false);
  assert.equal(sawCtx, true);
  assert.equal(rows.get("reminder:3"), null);
  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
});

test("email queue contains plugin dead-letter hook throw without crashing", async () => {
  const redis = new MemoryEmailQueueRedis();
  let hookCalls = 0;
  const warnings: Array<{ message: string; fields: Record<string, unknown> }> = [];
  const transport: EmailSender = {
    async send() {
      throw new Error("smtp down");
    },
  };
  const consumer = startTestConsumer({
    redis,
    transport,
    logger: {
      info() {},
      warn(message, fields) {
        warnings.push({ message, fields: (fields ?? {}) as Record<string, unknown> });
      },
      error() {},
    },
    pollTimeoutSeconds: 1,
    options: { maxAttempts: 1, backoffBaseMs: 1, maxBackoffMs: 1 },
    onPluginOutboundMailDeadLettered: () => {
      hookCalls += 1;
      throw new Error("plugin handler boom password=should-not-log");
    },
  });

  await redis.lPush(
    EMAIL_QUEUE_KEY,
    serializeEmailJob({
      id: "plugin-job-throw",
      createdAt: new Date().toISOString(),
      attempts: 0,
      message: sampleMessage,
      pluginSource: { pluginId: "license-plugin", tag: "reminder:1" },
    }),
  );

  for (let i = 0; i < 40 && redis.peekList(EMAIL_DEAD_KEY).length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await consumer.stop();

  assert.equal(hookCalls, 1);
  assert.equal(redis.peekList(EMAIL_DEAD_KEY).length, 1);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, "plugin outbound mail dead-letter hook failed");
  assert.equal(warnings[0]?.fields.pluginId, "license-plugin");
  assert.equal(JSON.stringify(warnings).includes("should-not-log"), false);
});
