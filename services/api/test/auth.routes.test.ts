import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AuthError, type AuthService } from "../src/auth/service.ts";
import { EmailTemplateError } from "../src/email/errors.ts";
import { createApiApp } from "../src/app.ts";
import type { ApiConfig } from "../src/config.ts";
import { createTestApiConfig } from "./test-api-config.ts";

class MockResponse {
  statusCode = 200;
  writableEnded = false;
  body = "";
  private readonly headers = new Map<string, string>();

  setHeader(name: string, value: string): void {
    this.headers.set(name.toLowerCase(), value);
  }

  end(chunk?: string): void {
    if (chunk) {
      this.body += chunk;
    }
    this.writableEnded = true;
  }
}

function loggerStub() {
  return {
    info(_message: string, _extra?: Record<string, unknown>) {},
    warn(_message: string, _extra?: Record<string, unknown>) {},
    error(_message: string, _extra?: Record<string, unknown>) {},
  };
}

const config: ApiConfig = createTestApiConfig();

function createAuthStub(overrides?: Partial<AuthService>) {
  return {
    startEmailLogin: async () => ({
      challengeId: "c1",
      expiresAt: "2026-01-01T00:05:00.000Z",
      resendAvailableAt: "2026-01-01T00:01:00.000Z",
    }),
    resendEmailCode: async () => ({
      challengeId: "c1",
      expiresAt: "2026-01-01T00:05:00.000Z",
      resendAvailableAt: "2026-01-01T00:01:00.000Z",
    }),
    confirmEmailCode: async () => ({
      authStateId: "state-1",
      userExists: false,
      nextStep: "registration" as const,
    }),
    ...(overrides ?? {}),
  } as unknown as AuthService;
}

async function dispatch(input: {
  method: string;
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
  authService?: AuthService;
}) {
  const app = createApiApp(config, loggerStub(), {
    authService: input.authService ?? createAuthStub(),
  });
  const handler = app.handler();

  const req = {
    method: input.method,
    url: input.url,
    headers: input.headers ?? {},
    body: input.body,
  } as IncomingMessage;
  const res = new MockResponse();

  await handler(req, res as unknown as ServerResponse);
  return res;
}

test("POST /auth/email/start returns challenge", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/auth/email/start",
    body: { email: "user@example.com" },
    headers: { "x-forwarded-for": "127.0.0.1" },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { challengeId: string };
  assert.equal(payload.challengeId, "c1");
});

test("POST /auth/email/start maps EmailTemplateError to 503", async () => {
  // Distinctive SMTP cause markers (digits alone can collide with snowflake requestId).
  const smtpCause =
    "connect ECONNREFUSED 127.0.0.1:4019 smtp-host=mail.internal.example smtp-user=leak-user";
  const res = await dispatch({
    method: "POST",
    url: "/auth/email/start",
    body: { email: "user@example.com" },
    headers: { "x-forwarded-for": "127.0.0.1" },
    authService: createAuthStub({
      startEmailLogin: async () => {
        throw new EmailTemplateError("EMAIL_SEND_FAILED", "smtp send failed", {
          cause: smtpCause,
        });
      },
    }),
  });

  assert.equal(res.statusCode, 503);
  const payload = JSON.parse(res.body) as {
    error: string;
    message: string;
    details?: Record<string, unknown>;
    requestId?: string;
  };
  assert.equal(payload.error, "EMAIL_SEND_FAILED");
  assert.equal(payload.message, "email send failed");
  assert.equal(payload.details, undefined);
  assert.equal(typeof payload.requestId, "string");
  assert.ok((payload.requestId ?? "").length > 0);

  // requestId is a decimal snowflake and may contain digit substrings like "4019"
  // by chance — assert leak markers only on client-visible fields excluding it.
  const { requestId: _requestId, ...clientVisible } = payload;
  const visibleJson = JSON.stringify(clientVisible);
  for (const marker of [
    "ECONNREFUSED",
    "4019",
    "127.0.0.1",
    "mail.internal.example",
    "leak-user",
    "smtp send failed",
    smtpCause,
  ]) {
    assert.equal(
      visibleJson.includes(marker),
      false,
      `SMTP detail marker must not appear outside requestId: ${marker}`,
    );
  }
  assert.equal(Object.keys(payload).sort().join(","), "error,message,requestId");
});


test("POST /auth/email/start validates email required", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/auth/email/start",
    body: {},
  });

  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "AUTH_BAD_REQUEST");
});

test("POST /auth/email/confirm maps auth error", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/auth/email/confirm",
    body: { challengeId: "c1", code: "000000" },
    authService: createAuthStub({
      confirmEmailCode: async () => {
        throw new AuthError("AUTH_CODE_INVALID", 400, "invalid code");
      },
    }),
  });

  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "AUTH_CODE_INVALID");
});

test("POST /auth/email/resend returns cooldown payload", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/auth/email/resend",
    body: { challengeId: "c1" },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { challengeId: string };
  assert.equal(payload.challengeId, "c1");
});
