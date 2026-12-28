import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { AuthError, type AuthService } from "../src/auth/service.ts";
import { HttpApp, REQUEST_ABORT_GRACE_MS } from "../src/http.ts";
import { createAuthEmailStartRoute } from "../src/routes/auth-email.ts";
import { createWorkspaceLogoPutRoute } from "../src/routes/workspace-key.ts";
import { WORKSPACE_LOGO_CIPHERTEXT_MAX_BYTES, type WorkspaceKeyService } from "../src/workspace-key/service.ts";

const MIB = 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;

class MockResponse extends EventEmitter {
  statusCode = 200;
  writableEnded = false;
  headersSent = false;
  body = "";
  private readonly headers = new Map<string, string>();

  setHeader(name: string, value: string): void {
    this.headers.set(name.toLowerCase(), value);
  }

  getHeader(name: string): string | undefined {
    return this.headers.get(name.toLowerCase());
  }

  end(chunk?: string): void {
    if (chunk) {
      this.body += chunk;
    }
    this.writableEnded = true;
    this.emit("finish");
  }
}

function countedRequest(
  method: string,
  url: string,
  totalBytes: number,
  options: { headers?: Record<string, string>; content?: Buffer } = {},
) {
  const content = options.content ?? Buffer.alloc(totalBytes, 0x61);
  const totalChunks = Math.ceil(content.length / CHUNK_BYTES);
  let pulled = 0;
  async function* chunks(): AsyncGenerator<Buffer> {
    for (let offset = 0; offset < content.length; offset += CHUNK_BYTES) {
      pulled += 1;
      yield content.subarray(offset, offset + CHUNK_BYTES);
    }
  }
  const req = Object.assign(Readable.from(chunks()), {
    method,
    url,
    headers: options.headers ?? {},
  }) as unknown as IncomingMessage;
  return { req, pulled: () => pulled, totalChunks };
}

function authStub(overrides: Partial<AuthService> = {}): AuthService {
  return {
    startEmailLogin: async () => ({
      challengeId: "c1",
      expiresAt: "2026-01-01T00:05:00.000Z",
      resendAvailableAt: "2026-01-01T00:01:00.000Z",
    }),
    ...overrides,
  } as unknown as AuthService;
}

function emailStartApp(authService: AuthService = authStub()): HttpApp {
  const app = new HttpApp();
  app.route("POST", "/auth/email/start", createAuthEmailStartRoute(authService));
  return app;
}

async function run(app: HttpApp, req: IncomingMessage): Promise<MockResponse> {
  const res = new MockResponse();
  await app.handler()(req, res as unknown as ServerResponse);
  return res;
}

test("oversized JSON on a route that answers 400 for invalid JSON now answers 413", async () => {
  const { req, pulled, totalChunks } = countedRequest("POST", "/auth/email/start", 6 * MIB);
  const res = await run(emailStartApp(), req);

  assert.equal(res.statusCode, 413);
  const payload = JSON.parse(res.body) as { error: string; requestId: string };
  assert.equal(payload.error, "PAYLOAD_TOO_LARGE");
  assert.ok(payload.requestId);
  assert.ok(pulled() < totalChunks / 2, "the oversized body must not be fully consumed");
  assert.equal(res.getHeader("connection"), "close");
});

test("the request is destroyed only after the 413 response has been flushed", async () => {
  const { req } = countedRequest("POST", "/auth/email/start", 4 * MIB);
  const stream = req as unknown as Readable;
  const res = new MockResponse();
  let destroyedWhenFlushed: boolean | undefined;
  res.once("finish", () => {
    destroyedWhenFlushed = stream.destroyed;
  });
  await emailStartApp().handler()(req, res as unknown as ServerResponse);

  assert.equal(res.statusCode, 413);
  assert.equal(res.writableEnded, true);
  assert.equal(destroyedWhenFlushed, false);
  await new Promise((resolve) => setTimeout(resolve, REQUEST_ABORT_GRACE_MS + 100));
  assert.equal(stream.destroyed, true);
});

test("oversized JSON via Content-Length answers 413 without reading the body", async () => {
  const { req, pulled } = countedRequest("POST", "/auth/email/start", 2 * MIB, {
    headers: { "content-length": String(2 * MIB) },
  });
  const res = await run(emailStartApp(), req);

  assert.equal(res.statusCode, 413);
  assert.equal(pulled(), 0);
});

test("invalid JSON on the same route still answers 400 invalid json", async () => {
  const { req } = countedRequest("POST", "/auth/email/start", 0, {
    content: Buffer.from("{not json"),
  });
  const res = await run(emailStartApp(), req);

  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string; message: string };
  assert.equal(payload.error, "AUTH_BAD_REQUEST");
  assert.equal(payload.message, "invalid json");
});

test("a normal JSON request on the same route still succeeds", async () => {
  const { req } = countedRequest("POST", "/auth/email/start", 0, {
    content: Buffer.from(JSON.stringify({ email: "user@example.com" })),
  });
  const res = await run(emailStartApp(), req);

  assert.equal(res.statusCode, 200);
  assert.equal((JSON.parse(res.body) as { challengeId: string }).challengeId, "c1");
});

test("service errors on the same route keep their own status", async () => {
  const { req } = countedRequest("POST", "/auth/email/start", 0, {
    content: Buffer.from(JSON.stringify({ email: "user@example.com" })),
  });
  const res = await run(
    emailStartApp(
      authStub({
        startEmailLogin: async () => {
          throw new AuthError("AUTH_BAD_REQUEST", 400, "nope");
        },
      }),
    ),
    req,
  );

  assert.equal(res.statusCode, 400);
});

function logoApp(onPut: (ciphertext: Uint8Array) => void): HttpApp {
  const service = {
    putLogo: async (_workspaceId: string, _userId: string, ciphertext: Uint8Array) => {
      onPut(ciphertext);
      return {
        keyVersion: 1,
        ciphertextBytes: ciphertext.byteLength,
        etag: "etag",
        updatedAt: "2026-01-01T00:00:00.000Z",
        quota: null,
      };
    },
  } as unknown as WorkspaceKeyService;
  const app = new HttpApp();
  app.route(
    "PUT",
    "/workspaces/:workspaceId/logo",
    createWorkspaceLogoPutRoute(service, async () => "1000000000000000009"),
  );
  return app;
}

const LOGO_URL = "/workspaces/1000000000000000099/logo";

test("PUT logo answers 413 (not 500) once the ciphertext cap is exceeded and stops reading", async () => {
  let stored = false;
  const { req, pulled, totalChunks } = countedRequest(
    "PUT",
    LOGO_URL,
    WORKSPACE_LOGO_CIPHERTEXT_MAX_BYTES + 8 * MIB,
  );
  const res = await run(
    logoApp(() => {
      stored = true;
    }),
    req,
  );

  assert.equal(res.statusCode, 413);
  assert.equal((JSON.parse(res.body) as { error: string }).error, "PAYLOAD_TOO_LARGE");
  assert.equal(stored, false);
  assert.ok(pulled() < totalChunks / 2);
});

test("PUT logo accepts a body exactly at the ciphertext cap", async () => {
  let storedBytes = -1;
  const { req } = countedRequest("PUT", LOGO_URL, WORKSPACE_LOGO_CIPHERTEXT_MAX_BYTES);
  const res = await run(
    logoApp((ciphertext) => {
      storedBytes = ciphertext.byteLength;
    }),
    req,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(storedBytes, WORKSPACE_LOGO_CIPHERTEXT_MAX_BYTES);
});
