import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";

import { deriveAes256KeyFromSessionSecret, deriveSmtpPasswordKey, openSecret, sealSecret } from "../src/crypto/server-aes.ts";
import { wipeSecretBytes } from "../src/crypto/secret-lifecycle.ts";
import {
  RuntimeEmailSender,
  SMTP_TEST_CONNECTION_TIMEOUT_MS,
  type EmailMessage,
} from "../src/email/service.ts";
import { registerServerMailSettingsRoutes } from "../src/mail-settings/routes.ts";
import {
  MailSettingsError,
  MailSettingsService,
  SMTP_LEGACY_PROBE_TIMEOUT_MS,
} from "../src/mail-settings/service.ts";
import type { MailDeliverySnapshot, ServerMailSettingsRow, ServerMailSettingsStore } from "../src/mail-settings/types.ts";
import {
  assertSmtpHostAllowed,
  isBlockedSmtpAddress,
  smtpAllowPrivateHostsEnabled,
  type SmtpHostResolver,
} from "../src/mail-settings/smtp-host-guard.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const WORKSPACE_ID = "1000000000000000100";
const OWNER_ID = "1000000000000000001";
const ADMIN_ID = "1000000000000000002";
const MEMBER_ID = "1000000000000000003";

class MemoryMailStore implements ServerMailSettingsStore {
  row: ServerMailSettingsRow | null = null;
  updatedBy: string | null = null;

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
    this.updatedBy = updatedBy;
    this.row = {
      ...row,
      updatedBy,
      smtpPasswordCiphertext: row.smtpPasswordCiphertext
        ? Buffer.from(row.smtpPasswordCiphertext)
        : null,
    };
  }

  async claimLegacySmtpProbe(probedAt: string): Promise<ServerMailSettingsRow | null> {
    const row = this.row;
    if (!row?.smtpHost?.trim() || row.smtpLegacyProbedAt || row.smtpVerifiedAt) {
      return null;
    }
    this.row = { ...row, smtpLegacyProbedAt: probedAt };
    return this.read();
  }

  async markLegacySmtpVerified(input: {
    verifiedAt: string;
    probedAt: string;
    smtpHost: string;
  }): Promise<boolean> {
    const row = this.row;
    if (
      !row ||
      row.smtpVerifiedAt ||
      row.smtpLegacyProbedAt !== input.probedAt ||
      row.smtpHost !== input.smtpHost
    ) {
      return false;
    }
    this.row = { ...row, smtpVerifiedAt: input.verifiedAt };
    return true;
  }
}

class MockResponse {
  statusCode = 200;
  writableEnded = false;
  body = "";

  setHeader(): void {}

  end(chunk?: string): void {
    if (chunk) {
      this.body += chunk;
    }
    this.writableEnded = true;
  }
}

function mailConfig(overrides: Partial<ReturnType<typeof createTestApiConfig>> = {}) {
  return createTestApiConfig({
    deploymentMode: "self_hosted",
    emailProvider: "logger",
    publicAppBaseUrl: "https://env.example",
    emailFrom: "env@example.com",
    smtpHost: "smtp.env.example",
    smtpPort: 2525,
    smtpSecure: false,
    smtpUser: "env-user",
    smtpPassword: "env-secret",
    ...overrides,
  });
}

function sealWithSessionSecret(sessionSecret: string, password: string): Buffer {
  const key = deriveSmtpPasswordKey(sessionSecret);
  try {
    return sealSecret(key, Buffer.from(password, "utf8"));
  } finally {
    wipeSecretBytes(key);
  }
}

function unreadableRow(): ServerMailSettingsRow {
  return {
    smtpHost: "smtp.db.example",
    smtpPort: 587,
    smtpTlsMode: "starttls",
    smtpUsername: "db-user",
    smtpPasswordCiphertext: sealWithSessionSecret("rotated-away-session-secret-32chars", "db-secret"),
    emailFrom: "db@example.com",
    publicAppUrl: "https://vault.customer.example",
    smtpVerifiedAt: null,
    smtpLegacyProbedAt: null,
    updatedBy: "tester",
  };
}

const publicResolver = async () => [{ address: "93.184.216.34", family: 4 }];

function createService(
  store = new MemoryMailStore(),
  options?: {
    config?: ReturnType<typeof mailConfig>;
    logger?: {
      info: (message: string, extra?: Record<string, unknown>) => void;
      warn: (message: string, extra?: Record<string, unknown>) => void;
      error: (message: string, extra?: Record<string, unknown>) => void;
    };
    sentSnapshots?: MailDeliverySnapshot[];
    verifySmtp?: (snapshot: MailDeliverySnapshot) => Promise<void>;
    instanceWorkspaceId?: string | null;
    resolveSmtpHost?: SmtpHostResolver;
    onSend?: () => void;
    legacyProbeTimeoutMs?: number;
  },
) {
  const sent: EmailMessage[] = [];
  const service = new MailSettingsService({
    store,
    config: options?.config ?? mailConfig(),
    users: {
      findById: async (id) => {
        if (id === OWNER_ID) {
          return { email: "owner@example.com" };
        }
        if (id === ADMIN_ID) {
          return { email: "admin@example.com" };
        }
        return null;
      },
    },
    workspaces: {
      findById: async (id) => (id === WORKSPACE_ID ? { ownerId: OWNER_ID } : null),
      hasAccess: async (id, userId) =>
        id === WORKSPACE_ID && (userId === OWNER_ID || userId === ADMIN_ID || userId === MEMBER_ID),
    },
    // Seeded owner/admin have settings_mail GET/PUT; members do not.
    assertPermission: async (_workspaceId, userId) => {
      if (userId === OWNER_ID || userId === ADMIN_ID) {
        return;
      }
      throw new MailSettingsError("ACCESS_DENIED", 403, "access denied");
    },
    readInstanceWorkspaceId: async () =>
      options?.instanceWorkspaceId === undefined ? WORKSPACE_ID : options.instanceWorkspaceId,
    resolveSmtpHost: options?.resolveSmtpHost ?? publicResolver,
    logger: options?.logger,
    sendSmtp: async (snapshot, message) => {
      options?.onSend?.();
      options?.sentSnapshots?.push(snapshot);
      sent.push(message);
    },
    verifySmtp: options?.verifySmtp,
    legacyProbeTimeoutMs: options?.legacyProbeTimeoutMs,
  });
  return { service, store, sent };
}

test("smtp password key is distinct from the 2FA key", () => {
  const secret = "test-session-secret-key-min-32-chars";
  const totp = deriveAes256KeyFromSessionSecret(secret);
  const smtp = deriveSmtpPasswordKey(secret);
  assert.equal(smtp.length, 32);
  assert.notEqual(Buffer.compare(totp, smtp), 0);
  assert.equal(Buffer.compare(deriveSmtpPasswordKey(secret), smtp), 0);
});

test("owner GET seeds once from environment then keeps database values", async () => {
  const { service, store } = createService();
  const settings = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(settings.smtpHost, "smtp.env.example");
  assert.equal(settings.smtpPort, 2525);
  assert.equal(settings.smtpTlsMode, "starttls");
  assert.equal(settings.smtpUsername, "env-user");
  assert.equal(settings.emailFrom, "env@example.com");
  assert.equal(settings.publicAppUrl, "https://env.example");
  assert.equal(settings.passwordSet, true);
  assert.equal(settings.smtpActive, false);
  assert.equal(settings.passwordUnreadable, false);
  assert.equal("smtpPassword" in settings, false);
  assert.equal(JSON.stringify(settings).includes("env-secret"), false);
  assert.equal(store.updatedBy, "system:env-seed");

  await service.updateForOwner(WORKSPACE_ID, OWNER_ID, { smtpHost: "" });
  const cleared = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(cleared.smtpHost, "");
  assert.equal(cleared.smtpActive, false);
  const effective = await service.effective();
  assert.equal(effective.smtpHost, "");
  assert.equal(effective.useSmtpTransport, false);
});

test("owner updates settings, empty password keeps the stored ciphertext, and clear empties password", async () => {
  const { service, store } = createService();
  const updated = await service.updateForOwner(WORKSPACE_ID, OWNER_ID, {
    smtpHost: "smtp.db.example",
    smtpPort: 587,
    smtpTlsMode: "starttls",
    smtpUsername: "db-user",
    emailFrom: "db@example.com",
    publicAppUrl: "https://vault.customer.example/",
    password: "db-secret",
  });
  assert.equal(updated.smtpHost, "smtp.db.example");
  assert.equal(updated.publicAppUrl, "https://vault.customer.example");
  assert.equal(updated.passwordSet, true);
  assert.equal(JSON.stringify(updated).includes("db-secret"), false);

  const stored = store.row?.smtpPasswordCiphertext;
  assert.ok(stored);
  assert.equal(stored.toString("utf8").includes("db-secret"), false);
  const opened = openSecret(deriveSmtpPasswordKey(mailConfig().sessionSecret), stored);
  assert.equal(opened.toString("utf8"), "db-secret");

  const kept = await service.updateForOwner(WORKSPACE_ID, OWNER_ID, {
    smtpHost: "smtp.db-2.example",
    password: "",
  });
  assert.equal(kept.smtpHost, "smtp.db-2.example");
  assert.equal(kept.passwordSet, true);
  assert.ok(store.row?.smtpPasswordCiphertext);
  assert.equal(
    openSecret(deriveSmtpPasswordKey(mailConfig().sessionSecret), store.row.smtpPasswordCiphertext).toString("utf8"),
    "db-secret",
  );

  const cleared = await service.updateForOwner(WORKSPACE_ID, OWNER_ID, { clearPassword: true });
  assert.equal(store.row?.smtpPasswordCiphertext, null);
  assert.equal(cleared.passwordSet, false);
  assert.equal(cleared.smtpActive, false);
  const effective = await service.effective();
  assert.equal(effective.smtpPassword, "");
  assert.equal(effective.publicAppBaseUrl, "https://vault.customer.example");
  assert.equal(effective.useSmtpTransport, false);
});

test("self-hosted: only the instance workspace owner can read and update; admins and members cannot", async () => {
  const { service } = createService();
  await assert.rejects(
    () => service.getForOwner(WORKSPACE_ID, ADMIN_ID),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 403,
  );
  await assert.rejects(
    () => service.updateForOwner(WORKSPACE_ID, ADMIN_ID, { smtpHost: "smtp.admin.example" }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 403,
  );
  await assert.rejects(
    () => service.sendTestEmail(WORKSPACE_ID, ADMIN_ID, { smtpHost: "smtp.admin.example" }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 403,
  );
  const ownerRead = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(ownerRead.smtpHost, "smtp.env.example");
  const ownerUpdate = await service.updateForOwner(WORKSPACE_ID, OWNER_ID, {
    smtpHost: "smtp.owner.example",
  });
  assert.equal(ownerUpdate.smtpHost, "smtp.owner.example");
  assert.equal(ownerUpdate.smtpActive, false);

  await assert.rejects(
    () => service.getForOwner(WORKSPACE_ID, MEMBER_ID),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 403);
      return true;
    },
  );
  await assert.rejects(
    () => service.updateForOwner(WORKSPACE_ID, MEMBER_ID, { smtpHost: "evil.example" }),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 403);
      return true;
    },
  );
});

test("public app URL and port are validated", async () => {
  const { service } = createService();
  await assert.rejects(
    () => service.updateForOwner(WORKSPACE_ID, OWNER_ID, { publicAppUrl: "javascript:alert(1)" }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "INVALID_PUBLIC_APP_URL");
      return true;
    },
  );
  await assert.rejects(
    () => service.updateForOwner(WORKSPACE_ID, OWNER_ID, { smtpPort: 0 }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "INVALID_SMTP_PORT");
      return true;
    },
  );
  const saved = await service.updateForOwner(WORKSPACE_ID, OWNER_ID, {
    publicAppUrl: "https://ok.example/app",
  });
  assert.equal(saved.publicAppUrl, "https://ok.example/app");
});

test("routes: owner can read/update, admins and members get 403, saas is 404, password stays out of JSON", async () => {
  const { service, store } = createService();
  const handlers = new Map<string, (ctx: {
    requestId: string;
    req: IncomingMessage;
    res: MockResponse;
    params: Record<string, string>;
  }) => Promise<void>>();
  registerServerMailSettingsRoutes(
    (method, path, handler) => {
      handlers.set(`${method} ${path}`, handler as never);
    },
    mailConfig(),
    service,
    async (req) => {
      const header = req.headers["x-user-id"];
      return typeof header === "string" ? header : null;
    },
  );

  async function call(method: string, path: string, userId: string | null, body?: unknown) {
    const handler = handlers.get(`${method} ${path}`);
    assert.ok(handler);
    const req = {
      method,
      headers: userId ? { "x-user-id": userId } : {},
      body,
    } as IncomingMessage;
    const res = new MockResponse();
    await handler({
      requestId: "req_test",
      req,
      res: res as unknown as ServerResponse,
      params: { workspaceId: WORKSPACE_ID },
    });
    return res;
  }

  const read = await call("GET", "/workspaces/:workspaceId/server-mail-settings", OWNER_ID);
  assert.equal(read.statusCode, 200);
  const readBody = JSON.parse(read.body) as Record<string, unknown>;
  assert.equal(readBody.smtp_host, "smtp.env.example");
  assert.equal(readBody.password_set, true);
  assert.equal(readBody.smtp_active, false);
  assert.equal(readBody.password_unreadable, false);
  assert.equal(Object.hasOwn(readBody, "password"), false);
  assert.equal(read.body.includes("env-secret"), false);

  const admin = await call("GET", "/workspaces/:workspaceId/server-mail-settings", ADMIN_ID);
  assert.equal(admin.statusCode, 403);
  const member = await call("PATCH", "/workspaces/:workspaceId/server-mail-settings", MEMBER_ID, {
    smtp_host: "nope.example",
  });
  assert.equal(member.statusCode, 403);

  const saved = await call("PATCH", "/workspaces/:workspaceId/server-mail-settings", OWNER_ID, {
    smtp_host: "smtp.saved.example",
    smtp_port: 465,
    smtp_tls_mode: "tls",
    smtp_username: "saved-user",
    email_from: "saved@example.com",
    public_app_url: "https://links.example",
    password: "saved-secret",
  });
  assert.equal(saved.statusCode, 200, saved.body);
  const savedBody = JSON.parse(saved.body) as Record<string, unknown>;
  assert.equal(savedBody.public_app_url, "https://links.example");
  assert.equal(savedBody.password_set, true);
  assert.equal(saved.body.includes("saved-secret"), false);
  assert.ok(store.row?.smtpPasswordCiphertext);
  assert.equal(store.row.smtpPasswordCiphertext.toString("utf8").includes("saved-secret"), false);

  const kept = await call("PATCH", "/workspaces/:workspaceId/server-mail-settings", OWNER_ID, {
    password: "",
    smtp_host: "smtp.kept.example",
  });
  assert.equal(kept.statusCode, 200, kept.body);
  assert.equal(
    openSecret(deriveSmtpPasswordKey(mailConfig().sessionSecret), store.row!.smtpPasswordCiphertext!).toString("utf8"),
    "saved-secret",
  );

  const saasHandlers = new Map<string, (ctx: {
    requestId: string;
    req: IncomingMessage;
    res: MockResponse;
    params: Record<string, string>;
  }) => Promise<void>>();
  registerServerMailSettingsRoutes(
    (method, path, handler) => {
      saasHandlers.set(`${method} ${path}`, handler as never);
    },
    createTestApiConfig({ deploymentMode: "saas" }),
    service,
    async () => OWNER_ID,
  );
  const saasHandler = saasHandlers.get("GET /workspaces/:workspaceId/server-mail-settings");
  assert.ok(saasHandler);
  const saasRes = new MockResponse();
  await saasHandler({
    requestId: "req_saas",
    req: { method: "GET", headers: { "x-user-id": OWNER_ID } } as IncomingMessage,
    res: saasRes as unknown as ServerResponse,
    params: { workspaceId: WORKSPACE_ID },
  });
  assert.equal(saasRes.statusCode, 404);
});

test("test email uses the form values, saves, and activates SMTP", async () => {
  const { service, sent } = createService();
  const saved = await service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {
    smtpHost: "smtp.form.example",
    smtpPort: 587,
    smtpTlsMode: "starttls",
    smtpUsername: "form-user",
    emailFrom: "form@example.com",
    publicAppUrl: "https://form.example",
    password: "form-secret",
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "owner@example.com");
  assert.equal(sent[0]?.from, "form@example.com");
  assert.match(sent[0]?.text ?? "", /https:\/\/form\.example/);
  assert.equal(JSON.stringify(sent[0]).includes("form-secret"), false);
  assert.equal(saved.smtpActive, true);
  assert.equal(saved.smtpHost, "smtp.form.example");
  assert.ok(saved.smtpVerifiedAt);
  assert.equal(await service.isOutboundActive(), true);
});

test("test email maps transport failures to stable codes without raw SMTP text", async () => {
  const store = new MemoryMailStore();
  const service = new MailSettingsService({
    store,
    config: mailConfig(),
    users: {
      findById: async () => ({ email: "owner@example.com" }),
    },
    workspaces: {
      findById: async () => ({ ownerId: OWNER_ID }),
      hasAccess: async () => true,
    },
    readInstanceWorkspaceId: async () => WORKSPACE_ID,
    resolveSmtpHost: publicResolver,
    sendSmtp: async () => {
      const error = new Error("smtp send failed");
      (error as { details?: { cause?: string } }).details = { cause: "connect ECONNREFUSED" };
      throw error;
    },
  });
  await assert.rejects(
    () =>
      service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {
        smtpHost: "smtp.form.example",
        smtpPort: 587,
        smtpTlsMode: "starttls",
        emailFrom: "form@example.com",
      }),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 502);
      assert.equal((error as { code?: string }).code, "SMTP_CONNECTION_REFUSED");
      assert.equal((error as { message?: string }).message, "smtp connection refused");
      assert.ok(!(error as { message?: string }).message?.includes("ECONNREFUSED"));
      return true;
    },
  );
});

test("test email hard-times out a hung SMTP send", async () => {
  const store = new MemoryMailStore();
  const hang = new Promise<void>(() => {
    /* never resolves */
  });
  const service = new MailSettingsService({
    store,
    config: mailConfig(),
    users: {
      findById: async () => ({ email: "owner@example.com" }),
    },
    workspaces: {
      findById: async () => ({ ownerId: OWNER_ID }),
      hasAccess: async () => true,
    },
    readInstanceWorkspaceId: async () => WORKSPACE_ID,
    resolveSmtpHost: publicResolver,
    smtpTestTimeoutMs: 50,
    sendSmtp: async () => hang,
  });
  await assert.rejects(
    () =>
      service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {
        smtpHost: "smtp.form.example",
        smtpPort: 587,
        smtpTlsMode: "starttls",
        emailFrom: "form@example.com",
      }),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 502);
      assert.equal((error as { code?: string }).code, "SMTP_TIMEOUT");
      assert.equal((error as { message?: string }).message, "smtp connection timed out");
      return true;
    },
  );
});

test("runtime sender uses the database SMTP host and sender without restart", async () => {
  const calls: Array<{ host: string; from: string }> = [];
  const sender = new RuntimeEmailSender(
    {
      async send() {
        throw new Error("base provider should not send");
      },
    },
    {
      async effective() {
        return {
          smtpHost: "smtp.live.example",
          smtpPort: 587,
          smtpTlsMode: "starttls",
          smtpUsername: "live",
          smtpPassword: "live-secret",
          emailFrom: "live@example.com",
          publicAppBaseUrl: "https://live.example",
          passwordSet: true,
          passwordUnreadable: false,
          useSmtpTransport: true,
        };
      },
    },
    async (snapshot, message) => {
      calls.push({ host: snapshot.smtpHost, from: message.from });
    },
  );
  await sender.send({
    to: "person@example.com",
    from: "stale@example.com",
    subject: "Hello",
    text: "Hi",
    html: "<p>Hi</p>",
  });
  assert.deepEqual(calls, [{ host: "smtp.live.example", from: "live@example.com" }]);
});

test("unreadable stored password is inactive until a new password is tested", async () => {
  const warnings: string[] = [];
  const store = new MemoryMailStore();
  store.row = unreadableRow();
  const sentSnapshots: MailDeliverySnapshot[] = [];
  const { service } = createService(store, {
    logger: {
      info() {},
      warn(message, extra) {
        warnings.push(JSON.stringify({ message, extra }));
      },
      error() {},
    },
    sentSnapshots,
  });

  let baseUsed = false;
  const sender = new RuntimeEmailSender(
    {
      async send() {
        baseUsed = true;
      },
    },
    service,
    async (snapshot) => {
      sentSnapshots.push(snapshot);
    },
  );
  await sender.send({
    to: "person@example.com",
    from: "stale@example.com",
    subject: "Code",
    text: "123456",
    html: "<p>123456</p>",
  });
  assert.equal(baseUsed, true);
  assert.equal(sentSnapshots.length, 0);
  assert.equal(await service.isOutboundActive(), false);

  const settings = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(settings.passwordUnreadable, true);
  assert.equal(settings.passwordSet, false);
  assert.equal(settings.smtpHost, "smtp.db.example");
  assert.equal(settings.smtpActive, false);

  await assert.rejects(
    () =>
      service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {
        smtpHost: "smtp.db.example",
        smtpPort: 587,
        smtpUsername: "db-user",
        emailFrom: "db@example.com",
      }),
    (error: unknown) => (error as { code?: string }).code === "SMTP_PASSWORD_UNAVAILABLE",
  );

  const activated = await service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {
    smtpHost: "smtp.db.example",
    smtpPort: 587,
    smtpUsername: "db-user",
    emailFrom: "db@example.com",
    password: "typed-secret",
  });
  assert.equal(activated.smtpActive, true);
  assert.equal(sentSnapshots[0]?.smtpPassword, "typed-secret");
  assert.ok(warnings.length >= 1);
});

test("unreadable stored password without an environment password is a 4xx on test email", async () => {
  const store = new MemoryMailStore();
  store.row = unreadableRow();
  const sentSnapshots: MailDeliverySnapshot[] = [];
  const { service, sent } = createService(store, {
    config: mailConfig({ smtpPassword: "" }),
    sentSnapshots,
  });

  const settings = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(settings.passwordUnreadable, true);
  assert.equal(settings.passwordSet, false);
  assert.equal(settings.smtpHost, "smtp.db.example");

  await assert.rejects(
    () => service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {}),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 409);
      assert.equal((error as { code?: string }).code, "SMTP_PASSWORD_UNAVAILABLE");
      assert.equal((error as { message?: string }).message.includes("db-secret"), false);
      return true;
    },
  );

  const handlers = new Map<string, (ctx: {
    requestId: string;
    req: IncomingMessage;
    res: MockResponse;
    params: Record<string, string>;
  }) => Promise<void>>();
  registerServerMailSettingsRoutes(
    (method, path, handler) => {
      handlers.set(`${method} ${path}`, handler as never);
    },
    mailConfig({ smtpPassword: "" }),
    service,
    async () => OWNER_ID,
  );
  const handler = handlers.get("POST /workspaces/:workspaceId/server-mail-settings/test-email");
  assert.ok(handler);
  const res = new MockResponse();
  await handler({
    requestId: "req_unreadable",
    req: { method: "POST", headers: { "x-user-id": OWNER_ID }, body: {} } as IncomingMessage,
    res: res as unknown as ServerResponse,
    params: { workspaceId: WORKSPACE_ID },
  });
  assert.equal(res.statusCode, 409);
  const body = JSON.parse(res.body) as { error?: string };
  assert.equal(body.error, "SMTP_PASSWORD_UNAVAILABLE");

  const read = handlers.get("GET /workspaces/:workspaceId/server-mail-settings");
  assert.ok(read);
  const readRes = new MockResponse();
  await read({
    requestId: "req_unreadable_get",
    req: { method: "GET", headers: { "x-user-id": OWNER_ID } } as IncomingMessage,
    res: readRes as unknown as ServerResponse,
    params: { workspaceId: WORKSPACE_ID },
  });
  assert.equal(readRes.statusCode, 200);
  assert.equal((JSON.parse(readRes.body) as { password_unreadable?: boolean }).password_unreadable, true);

  await service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {
    smtpHost: "smtp.db.example",
    smtpPort: 587,
    smtpTlsMode: "starttls",
    emailFrom: "db@example.com",
    password: "typed-secret",
  });
  assert.equal(sentSnapshots[0]?.smtpHost, "smtp.db.example");
  assert.equal(sentSnapshots[0]?.smtpPassword, "typed-secret");
  assert.equal(JSON.stringify(sent).includes("typed-secret"), false);
});

test("saving a new password clears the unreadable state", async () => {
  const store = new MemoryMailStore();
  store.row = unreadableRow();
  const { service } = createService(store);

  const before = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(before.passwordUnreadable, true);

  const updated = await service.updateForOwner(WORKSPACE_ID, OWNER_ID, { password: "rotated-secret" });
  assert.equal(updated.passwordUnreadable, false);
  assert.equal(updated.passwordSet, true);
  assert.equal(updated.smtpHost, "smtp.db.example");
  assert.equal(JSON.stringify(updated).includes("rotated-secret"), false);

  const effective = await service.effective();
  assert.equal(effective.passwordUnreadable, false);
  assert.equal(effective.smtpPassword, "rotated-secret");
  assert.equal(effective.smtpHost, "smtp.db.example");
  assert.equal(effective.smtpUsername, "db-user");
  assert.equal(
    openSecret(deriveSmtpPasswordKey(mailConfig().sessionSecret), store.row!.smtpPasswordCiphertext!).toString("utf8"),
    "rotated-secret",
  );

  const again = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(again.passwordUnreadable, false);
});

function legacySavedRow(): ServerMailSettingsRow {
  return {
    smtpHost: "smtp.legacy.example",
    smtpPort: 587,
    smtpTlsMode: "starttls",
    smtpUsername: "legacy-user",
    smtpPasswordCiphertext: sealWithSessionSecret(mailConfig().sessionSecret, "legacy-secret"),
    emailFrom: "legacy@example.com",
    publicAppUrl: "https://legacy.example",
    smtpVerifiedAt: null,
    smtpLegacyProbedAt: null,
    updatedBy: "owner-before-upgrade",
  };
}

test("first start verifies saved pre-upgrade SMTP without sending mail", async () => {
  assert.equal(SMTP_LEGACY_PROBE_TIMEOUT_MS, 10_000);
  const store = new MemoryMailStore();
  store.row = legacySavedRow();
  const logs: string[] = [];
  let verified = 0;
  const { service, sent } = createService(store, {
    logger: {
      info(message) {
        logs.push(message);
      },
      warn(message) {
        logs.push(message);
      },
      error(message) {
        logs.push(message);
      },
    },
    verifySmtp: async (snapshot) => {
      verified += 1;
      assert.equal(snapshot.smtpHost, "smtp.legacy.example");
      assert.equal(snapshot.smtpPassword, "legacy-secret");
    },
  });

  await service.probeLegacySmtpOnce();
  assert.equal(verified, 1);
  assert.equal(sent.length, 0);
  assert.equal(await service.isOutboundActive(), true);
  assert.equal(logs.includes("legacy smtp settings verified"), true);
  assert.equal(JSON.stringify(logs).includes("legacy-secret"), false);

  await service.probeLegacySmtpOnce();
  assert.equal(verified, 1);
});

test("failed upgrade SMTP check leaves mail inactive and does not retry", async () => {
  const store = new MemoryMailStore();
  store.row = legacySavedRow();
  const logs: string[] = [];
  let verified = 0;
  const { service } = createService(store, {
    logger: {
      info(message) {
        logs.push(message);
      },
      warn(message, extra) {
        logs.push(JSON.stringify({ message, extra }));
      },
      error(message, extra) {
        logs.push(JSON.stringify({ message, extra }));
      },
    },
    verifySmtp: async () => {
      verified += 1;
      throw new Error("auth failed for legacy-secret");
    },
  });

  await service.probeLegacySmtpOnce();
  assert.equal(verified, 1);
  assert.equal(await service.isOutboundActive(), false);
  assert.equal(logs.some((line) => line.includes("legacy smtp check failed")), true);
  assert.equal(JSON.stringify(logs).includes("legacy-secret"), false);

  await service.probeLegacySmtpOnce();
  assert.equal(verified, 1);
});

test("upgrade SMTP check stops at the timeout and leaves mail inactive", async () => {
  const store = new MemoryMailStore();
  store.row = legacySavedRow();
  const { service } = createService(store, {
    legacyProbeTimeoutMs: 30,
    verifySmtp: async () => new Promise(() => undefined),
  });
  const started = Date.now();
  await service.probeLegacySmtpOnce();
  assert.ok(Date.now() - started < 1_000);
  assert.equal(await service.isOutboundActive(), false);
  await service.probeLegacySmtpOnce();
});

test("env seed and a saved form are not activated by the upgrade check", async () => {
  let verified = 0;
  const seeded = createService(undefined, {
    verifySmtp: async () => {
      verified += 1;
    },
  });
  await seeded.service.probeLegacySmtpOnce();
  assert.equal(verified, 0);
  assert.equal(await seeded.service.isOutboundActive(), false);
  assert.ok(seeded.store.row?.smtpLegacyProbedAt);

  const store = new MemoryMailStore();
  store.row = legacySavedRow();
  const saved = createService(store, {
    verifySmtp: async () => {
      verified += 1;
    },
  });
  const updated = await saved.service.updateForOwner(WORKSPACE_ID, OWNER_ID, {
    smtpHost: "smtp.typed.example",
  });
  assert.equal(updated.smtpActive, false);
  await saved.service.probeLegacySmtpOnce();
  assert.equal(verified, 0);
  assert.equal(await saved.service.isOutboundActive(), false);
});

test("saas does not probe saved SMTP on startup", async () => {
  const store = new MemoryMailStore();
  store.row = legacySavedRow();
  let verified = 0;
  const { service } = createService(store, {
    config: mailConfig({ deploymentMode: "saas" }),
    verifySmtp: async () => {
      verified += 1;
    },
  });
  await service.probeLegacySmtpOnce();
  assert.equal(verified, 0);
  assert.equal(store.row?.smtpVerifiedAt, null);
  assert.equal(store.row?.smtpLegacyProbedAt, null);
});

test("SMTP interactive test timeout default is 30 seconds", () => {
  assert.equal(SMTP_TEST_CONNECTION_TIMEOUT_MS, 30_000);
});

test("setup test email activates SMTP; skip leaves mail inactive", async () => {
  const { service: activateService, sent } = createService();
  const activated = await activateService.sendTestEmailForSetup(
    {
      smtpHost: "smtp.setup.example",
      smtpPort: 587,
      smtpTlsMode: "starttls",
      smtpUsername: "setup-user",
      emailFrom: "setup@example.com",
      publicAppUrl: "https://setup.example",
      password: "setup-secret",
    },
    "operator@example.com",
    "system:setup",
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "operator@example.com");
  assert.equal(activated.smtpActive, true);
  assert.ok(activated.smtpVerifiedAt);
  assert.equal(await activateService.isOutboundActive(), true);

  const { service: skipService, store } = createService();
  // Seed first so skip writes over env seed.
  await skipService.getPublicSettings();
  assert.equal(store.updatedBy, "system:env-seed");
  const skipped = await skipService.skipMailForSetup("system:setup");
  assert.equal(skipped.smtpActive, false);
  assert.equal(skipped.smtpVerifiedAt, null);
  assert.equal(store.updatedBy, "system:setup");
  assert.equal(await skipService.isOutboundActive(), false);
  // Cleared host after skip must not re-merge EMAIL_* from env.
  await skipService.updateForSetup({ smtpHost: "" }, "system:setup");
  const afterClear = await skipService.getPublicSettings();
  assert.equal(afterClear.smtpHost, "");
  assert.equal(afterClear.smtpActive, false);
});

const OTHER_WORKSPACE_ID = "1000000000000000200";
const OTHER_OWNER_ID = "1000000000000000004";

function createMultiWorkspaceService(options?: { onSend?: () => void }) {
  const store = new MemoryMailStore();
  const sent: EmailMessage[] = [];
  const service = new MailSettingsService({
    store,
    config: mailConfig(),
    users: { findById: async () => ({ email: "someone@example.com" }) },
    workspaces: {
      findById: async (id) => {
        if (id === WORKSPACE_ID) return { ownerId: OWNER_ID };
        if (id === OTHER_WORKSPACE_ID) return { ownerId: OTHER_OWNER_ID };
        return null;
      },
      hasAccess: async (id, userId) =>
        (id === WORKSPACE_ID && (userId === OWNER_ID || userId === ADMIN_ID)) ||
        (id === OTHER_WORKSPACE_ID && userId === OTHER_OWNER_ID),
    },
    assertPermission: async () => {},
    readInstanceWorkspaceId: async () => WORKSPACE_ID,
    resolveSmtpHost: publicResolver,
    sendSmtp: async (_snapshot, message) => {
      options?.onSend?.();
      sent.push(message);
    },
  });
  return { service, sent };
}

test("owner of another workspace gets 403 on read, update and test email", async () => {
  const { service, sent } = createMultiWorkspaceService();
  const denied = (error: unknown) => (error as { statusCode?: number }).statusCode === 403;
  await assert.rejects(() => service.getForOwner(OTHER_WORKSPACE_ID, OTHER_OWNER_ID), denied);
  await assert.rejects(
    () => service.updateForOwner(OTHER_WORKSPACE_ID, OTHER_OWNER_ID, { smtpHost: "smtp.other.example" }),
    denied,
  );
  await assert.rejects(
    () =>
      service.sendTestEmail(OTHER_WORKSPACE_ID, OTHER_OWNER_ID, {
        smtpHost: "smtp.other.example",
        emailFrom: "other@example.com",
      }),
    denied,
  );
  assert.equal(sent.length, 0);
});

test("instance workspace owner can read, update and send a test email; non-owner with permission cannot", async () => {
  const { service, sent } = createMultiWorkspaceService();
  const settings = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(settings.smtpHost, "smtp.env.example");
  const updated = await service.updateForOwner(WORKSPACE_ID, OWNER_ID, { smtpHost: "smtp.owner.example" });
  assert.equal(updated.smtpHost, "smtp.owner.example");
  const tested = await service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {
    smtpHost: "smtp.owner.example",
    emailFrom: "owner@example.com",
  });
  assert.equal(tested.smtpActive, true);
  assert.equal(sent.length, 1);

  const denied = (error: unknown) => (error as { statusCode?: number }).statusCode === 403;
  await assert.rejects(() => service.getForOwner(WORKSPACE_ID, ADMIN_ID), denied);
  await assert.rejects(() => service.updateForOwner(WORKSPACE_ID, ADMIN_ID, {}), denied);
  await assert.rejects(() => service.sendTestEmail(WORKSPACE_ID, ADMIN_ID, {}), denied);
});

test("self-hosted owner routes fail closed without an instance workspace", async () => {
  const unset = createService(undefined, { instanceWorkspaceId: null });
  await assert.rejects(
    () => unset.service.getForOwner(WORKSPACE_ID, OWNER_ID),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 403,
  );
  const service = new MailSettingsService({
    store: new MemoryMailStore(),
    config: mailConfig(),
    users: { findById: async () => ({ email: "owner@example.com" }) },
    workspaces: {
      findById: async () => ({ ownerId: OWNER_ID }),
      hasAccess: async () => true,
    },
  });
  await assert.rejects(
    () => service.getForOwner(WORKSPACE_ID, OWNER_ID),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 403,
  );
});

function withAllowPrivateHosts(value: string | undefined) {
  const previous = process.env.SMTP_ALLOW_PRIVATE_HOSTS;
  if (value === undefined) {
    delete process.env.SMTP_ALLOW_PRIVATE_HOSTS;
  } else {
    process.env.SMTP_ALLOW_PRIVATE_HOSTS = value;
  }
  return () => {
    if (previous === undefined) {
      delete process.env.SMTP_ALLOW_PRIVATE_HOSTS;
    } else {
      process.env.SMTP_ALLOW_PRIVATE_HOSTS = previous;
    }
  };
}

test("blocked smtp hosts are rejected before any connection is attempted", async () => {
  const restore = withAllowPrivateHosts(undefined);
  try {
    let sends = 0;
    let verifies = 0;
    const loopbackResolver: SmtpHostResolver = async () => [{ address: "127.0.0.1", family: 4 }];
    const { service } = createService(undefined, {
      onSend: () => {
        sends += 1;
      },
      verifySmtp: async () => {
        verifies += 1;
      },
      resolveSmtpHost: loopbackResolver,
    });
    for (const host of ["127.0.0.1", "169.254.169.254", "::1", "localhost", "::ffff:127.0.0.1", "[::1]"]) {
      await assert.rejects(
        () => service.updateForOwner(WORKSPACE_ID, OWNER_ID, { smtpHost: host }),
        (error: unknown) => {
          assert.equal(error instanceof MailSettingsError, true);
          assert.equal((error as MailSettingsError).statusCode, 400);
          return true;
        },
      );
      await assert.rejects(
        () =>
          service.sendTestEmail(WORKSPACE_ID, OWNER_ID, { smtpHost: host, emailFrom: "owner@example.com" }),
        (error: unknown) => (error as { statusCode?: number }).statusCode === 400,
      );
    }
    await assert.rejects(
      () => service.updateForOwner(WORKSPACE_ID, OWNER_ID, { smtpHost: "127.0.0.1" }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, "SMTP_HOST_NOT_ALLOWED");
        assert.equal((error as { message?: string }).message, "smtp host address is not allowed");
        return true;
      },
    );
    await assert.rejects(
      () =>
        service.sendTestEmailForSetup(
          { smtpHost: "127.0.0.1", emailFrom: "setup@example.com" },
          "operator@example.com",
          "system:setup",
        ),
      (error: unknown) => (error as { code?: string }).code === "SMTP_HOST_NOT_ALLOWED",
    );
    await assert.rejects(
      () => service.updateForSetup({ smtpHost: "localhost" }, "system:setup"),
      (error: unknown) => (error as { code?: string }).code === "SMTP_HOST_NOT_ALLOWED",
    );
    assert.equal(sends, 0);
    assert.equal(verifies, 0);
  } finally {
    restore();
  }
});

test("a stored blocked host is rejected before the test email is dispatched", async () => {
  const restore = withAllowPrivateHosts(undefined);
  try {
    let sends = 0;
    const store = new MemoryMailStore();
    store.row = { ...legacySavedRow(), smtpHost: "127.0.0.1" };
    const { service } = createService(store, {
      onSend: () => {
        sends += 1;
      },
    });
    await assert.rejects(
      () => service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {}),
      (error: unknown) => (error as { code?: string }).code === "SMTP_HOST_NOT_ALLOWED",
    );
    assert.equal(sends, 0);
  } finally {
    restore();
  }
});

test("SMTP_ALLOW_PRIVATE_HOSTS lets a local smtp host pass save and send", async () => {
  const restore = withAllowPrivateHosts("TRUE");
  try {
    let sends = 0;
    const { service } = createService(undefined, {
      onSend: () => {
        sends += 1;
      },
    });
    const saved = await service.updateForOwner(WORKSPACE_ID, OWNER_ID, { smtpHost: "127.0.0.1" });
    assert.equal(saved.smtpHost, "127.0.0.1");
    const tested = await service.sendTestEmail(WORKSPACE_ID, OWNER_ID, {
      smtpHost: "localhost",
      emailFrom: "owner@example.com",
    });
    assert.equal(tested.smtpActive, true);
    assert.equal(sends, 1);
  } finally {
    restore();
  }
});

test("isBlockedSmtpAddress classifies loopback, unspecified, link-local and mapped addresses", () => {
  const blocked = [
    "127.0.0.1",
    "127.255.255.254",
    "0.0.0.0",
    "0.1.2.3",
    "169.254.169.254",
    "::1",
    "0:0:0:0:0:0:0:1",
    "fe80::1",
    "febf::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:7f00:1",
    "::FFFF:A9FE:A9FE",
    "::ffff:0.0.0.0",
  ];
  for (const address of blocked) {
    assert.equal(isBlockedSmtpAddress(address), true, address);
  }
  const allowed = [
    "10.0.0.5",
    "192.168.1.1",
    "93.184.216.34",
    "128.0.0.1",
    "169.253.0.1",
    "2001:db8::1",
    "fec0::1",
    "::ffff:93.184.216.34",
    "::ffff:a00:1",
    "smtp.example.com",
  ];
  for (const address of allowed) {
    assert.equal(isBlockedSmtpAddress(address), false, address);
  }
});

test("assertSmtpHostAllowed checks every resolved address and tolerates DNS failures", async () => {
  const mixed: SmtpHostResolver = async () => [
    { address: "93.184.216.34", family: 4 },
    { address: "::ffff:7f00:1", family: 6 },
  ];
  await assert.rejects(
    () => assertSmtpHostAllowed("relay.example.com", { resolve: mixed, allowPrivateHosts: false }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "SMTP_HOST_NOT_ALLOWED");
      assert.equal(String((error as Error).message).includes("127.0.0.1"), false);
      return true;
    },
  );
  await assertSmtpHostAllowed("relay.example.com", { resolve: mixed, allowPrivateHosts: true });
  await assertSmtpHostAllowed("relay.example.com", {
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    allowPrivateHosts: false,
  });
  await assertSmtpHostAllowed("missing.example.com", {
    resolve: async () => {
      throw new Error("ENOTFOUND");
    },
    allowPrivateHosts: false,
  });
  let resolved = 0;
  await assert.rejects(() =>
    assertSmtpHostAllowed("[::1]", {
      resolve: async () => {
        resolved += 1;
        return [];
      },
      allowPrivateHosts: false,
    }),
  );
  assert.equal(resolved, 0);
});

test("SMTP_ALLOW_PRIVATE_HOSTS accepts true and 1 case-insensitively", () => {
  assert.equal(smtpAllowPrivateHostsEnabled({ SMTP_ALLOW_PRIVATE_HOSTS: "true" }), true);
  assert.equal(smtpAllowPrivateHostsEnabled({ SMTP_ALLOW_PRIVATE_HOSTS: "True" }), true);
  assert.equal(smtpAllowPrivateHostsEnabled({ SMTP_ALLOW_PRIVATE_HOSTS: "1" }), true);
  assert.equal(smtpAllowPrivateHostsEnabled({ SMTP_ALLOW_PRIVATE_HOSTS: "false" }), false);
  assert.equal(smtpAllowPrivateHostsEnabled({}), false);
});

test("fresh seed ignores the built-in default sender address", async () => {
  const { service, store } = createService(undefined, {
    config: mailConfig({ emailFrom: "no-reply@okkey.local" }),
  });
  const settings = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(settings.emailFrom, "");
  assert.equal(store.row?.emailFrom, null);
});

test("an explicit EMAIL_FROM from the environment is seeded and returned", async () => {
  const { service } = createService(undefined, {
    config: mailConfig({ emailFrom: "mailer@corp.example" }),
  });
  const settings = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(settings.emailFrom, "mailer@corp.example");
});

test("already seeded built-in default with inactive SMTP is returned empty", async () => {
  const store = new MemoryMailStore();
  store.row = { ...legacySavedRow(), emailFrom: "no-reply@okkey.local", updatedBy: "system:env-seed" };
  const { service } = createService(store);
  const settings = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(settings.emailFrom, "");
  assert.equal((await service.getPublicSettings()).emailFrom, "");

  const saved = await service.updateForOwner(WORKSPACE_ID, OWNER_ID, { smtpHost: "smtp.next.example" });
  assert.equal(saved.emailFrom, "");
  assert.equal(store.row?.emailFrom, null);
});

test("explicitly saved sender address is returned, even if it equals the built-in default", async () => {
  const store = new MemoryMailStore();
  store.row = { ...legacySavedRow(), emailFrom: "no-reply@okkey.local", updatedBy: OWNER_ID };
  const { service } = createService(store);
  const settings = await service.getForOwner(WORKSPACE_ID, OWNER_ID);
  assert.equal(settings.emailFrom, "no-reply@okkey.local");

  const other = createService();
  const saved = await other.service.updateForOwner(WORKSPACE_ID, OWNER_ID, { emailFrom: "me@example.com" });
  assert.equal(saved.emailFrom, "me@example.com");
});

test("test email goes to recipient_email when given, else to the current user", async () => {
  const form = {
    smtpHost: "smtp.form.example",
    smtpPort: 587,
    smtpTlsMode: "starttls" as const,
    emailFrom: "form@example.com",
  };
  const { service, sent } = createService();
  await service.sendTestEmail(WORKSPACE_ID, OWNER_ID, form, " other@example.com ");
  assert.equal(sent[0]?.to, "other@example.com");
  await service.sendTestEmail(WORKSPACE_ID, OWNER_ID, form, "");
  assert.equal(sent[1]?.to, "owner@example.com");
  await service.sendTestEmail(WORKSPACE_ID, OWNER_ID, form);
  assert.equal(sent[2]?.to, "owner@example.com");
});

test("test email route validates recipient_email and keeps access checks", async () => {
  const { service, sent } = createService();
  const handlers = new Map<string, (ctx: {
    requestId: string;
    req: IncomingMessage;
    res: MockResponse;
    params: Record<string, string>;
  }) => Promise<void>>();
  registerServerMailSettingsRoutes(
    (method, path, handler) => {
      handlers.set(`${method} ${path}`, handler as never);
    },
    mailConfig(),
    service,
    async (req) => {
      const header = req.headers["x-user-id"];
      return typeof header === "string" ? header : null;
    },
  );
  const handler = handlers.get("POST /workspaces/:workspaceId/server-mail-settings/test-email");
  assert.ok(handler);
  async function post(userId: string, body: Record<string, unknown>) {
    const res = new MockResponse();
    await handler!({
      requestId: "req_recipient",
      req: { method: "POST", headers: { "x-user-id": userId }, body } as IncomingMessage,
      res: res as unknown as ServerResponse,
      params: { workspaceId: WORKSPACE_ID },
    });
    return res;
  }
  const form = {
    smtp_host: "smtp.form.example",
    smtp_port: 587,
    smtp_tls_mode: "starttls",
    email_from: "form@example.com",
  };

  const invalid = await post(OWNER_ID, { ...form, recipient_email: "not-an-email" });
  assert.equal(invalid.statusCode, 400);
  assert.equal((JSON.parse(invalid.body) as { error?: string }).error, "INVALID_RECIPIENT_EMAIL");
  const wrongType = await post(OWNER_ID, { ...form, recipient_email: 5 });
  assert.equal(wrongType.statusCode, 400);
  assert.equal(sent.length, 0);

  const denied = await post(ADMIN_ID, { ...form, recipient_email: "other@example.com" });
  assert.equal(denied.statusCode, 403);
  assert.equal(sent.length, 0);

  const ok = await post(OWNER_ID, { ...form, recipient_email: "other@example.com" });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(sent[0]?.to, "other@example.com");
});
