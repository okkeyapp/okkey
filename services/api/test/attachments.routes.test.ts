import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { createApiApp } from "../src/app.ts";
import type { ApiConfig } from "../src/config.ts";
import { AttachmentServiceError, type AttachmentService } from "../src/attachments/service.ts";
import type { SessionService } from "../src/session/service.ts";
import { createTestApiConfig } from "./test-api-config.ts";

class MockResponse {
  statusCode = 200;
  writableEnded = false;
  body = Buffer.alloc(0);
  private readonly headers = new Map<string, string>();

  setHeader(name: string, value: string): void {
    this.headers.set(name.toLowerCase(), value);
  }

  getHeader(name: string): string | undefined {
    return this.headers.get(name.toLowerCase());
  }

  end(chunk?: string | Buffer): void {
    if (chunk) {
      const next = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      this.body = Buffer.concat([this.body, next]);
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

function createSessionServiceStub(): SessionService {
  return {
    async resolveAccessToken(token: string) {
      return token.trim() === "test-access-token"
        ? { userId: "1000000000000000009", deviceId: "1000000000000000008", scope: null, tokenHash: "hash" }
        : null;
    },
  } as unknown as SessionService;
}

function createAttachmentServiceStub(overrides?: Partial<AttachmentService>): AttachmentService {
  return {
    // Mirrors the real default: 2 MiB file limit plus 1 MiB encryption overhead.
    resolveMaxEncryptedUploadBytes: async () => 3 * 1024 * 1024,
    upload: async () => ({
      attachmentId: "1000000000000000003",
      name: "secret.pdf",
      mimeType: "application/pdf",
      sizeBytes: 123,
    }),
    download: async () => ({
      record: {
        id: "1000000000000000003",
        vaultId: "1000000000000000001",
        itemId: "1000000000000000002",
        storageKey: "attachments/1000000000000000001/1000000000000000003",
        encryptedKey: Uint8Array.from([1, 2, 3]),
        size: 123,
        createdAt: "",
      },
      encryptedBody: Uint8Array.from([4, 5, 6]),
      name: "secret.pdf",
      mimeType: "application/pdf",
    }),
    delete: async () => undefined,
    ...(overrides ?? {}),
  } as unknown as AttachmentService;
}

const config: ApiConfig = createTestApiConfig();

async function dispatch(input: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: Uint8Array;
  /** Real stream body (instead of the mocked `body` property). */
  stream?: Readable;
  attachmentService?: AttachmentService;
}) {
  const app = createApiApp(config, loggerStub(), {
    attachmentService: input.attachmentService ?? createAttachmentServiceStub(),
    sessionService: createSessionServiceStub(),
  });
  const mockedReq = {
    method: input.method,
    url: input.url,
    headers: input.headers ?? {},
    body: input.body,
  } as IncomingMessage & { body?: Uint8Array };
  const req = input.stream
    ? (Object.assign(input.stream, {
        method: input.method,
        url: input.url,
        headers: input.headers ?? {},
      }) as unknown as IncomingMessage)
    : mockedReq;
  const res = new MockResponse();

  await app.handler()(req, res as unknown as ServerResponse);
  return res;
}

test("POST /vaults/:vaultId/items/:itemId/attachments requires auth", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/vaults/1000000000000000001/items/1000000000000000002/attachments",
    headers: {
      "x-encrypted-key": Buffer.from([1, 2, 3]).toString("base64"),
      "x-file-name": "secret.pdf",
    },
    body: Uint8Array.from([4, 5, 6]),
  });

  assert.equal(res.statusCode, 401);
  assert.equal(JSON.parse(res.body.toString()).error, "AUTH_REQUIRED");
});

test("POST /vaults/:vaultId/items/:itemId/attachments uploads encrypted body", async () => {
  let seenUserId = "";
  let seenBody = new Uint8Array();
  let seenPurpose: string | undefined;
  const res = await dispatch({
    method: "POST",
    url: "/vaults/1000000000000000001/items/1000000000000000002/attachments",
    headers: {
      authorization: "Bearer test-access-token",
      "x-encrypted-key": Buffer.from([1, 2, 3]).toString("base64"),
      "x-file-name": encodeURIComponent("secret.pdf"),
      "x-file-mime-type": "application/pdf",
      "x-file-size": "123",
      "x-attachment-purpose": "item-favicon",
    },
    body: Uint8Array.from([4, 5, 6]),
    attachmentService: createAttachmentServiceStub({
      upload: async (input) => {
        seenUserId = input.userId;
        seenBody = input.encryptedBody;
        seenPurpose = input.purpose;
        return {
          attachmentId: "1000000000000000003",
          name: input.fileName,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
        };
      },
    }),
  });

  assert.equal(res.statusCode, 201);
  assert.equal(seenUserId, "1000000000000000009");
  assert.deepEqual(seenBody, Uint8Array.from([4, 5, 6]));
  assert.equal(seenPurpose, "item-favicon");
  assert.equal(JSON.parse(res.body.toString()).attachmentId, "1000000000000000003");
});

test("GET /vaults/:vaultId/items/:itemId/attachments/:attachmentId returns encrypted bytes", async () => {
  const res = await dispatch({
    method: "GET",
    url: "/vaults/1000000000000000001/items/1000000000000000002/attachments/1000000000000000003",
    headers: { authorization: "Bearer test-access-token" },
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, Buffer.from([4, 5, 6]));
  assert.equal(res.getHeader("content-type"), "application/octet-stream");
  assert.equal(res.getHeader("x-content-type-options"), "nosniff");
  assert.equal(res.getHeader("x-encrypted-key"), Buffer.from([1, 2, 3]).toString("base64"));
  assert.equal(res.getHeader("x-file-mime-type"), "application/pdf");
});

test("DELETE /vaults/:vaultId/items/:itemId/attachments/:attachmentId returns 204", async () => {
  let deleted = false;
  const res = await dispatch({
    method: "DELETE",
    url: "/vaults/1000000000000000001/items/1000000000000000002/attachments/1000000000000000003",
    headers: { authorization: "Bearer test-access-token" },
    attachmentService: createAttachmentServiceStub({
      delete: async () => {
        deleted = true;
      },
    }),
  });

  assert.equal(res.statusCode, 204);
  assert.equal(deleted, true);
});

const UPLOAD_URL = "/vaults/1000000000000000001/items/1000000000000000002/attachments";

function uploadHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: "Bearer test-access-token",
    "x-encrypted-key": Buffer.from([1, 2, 3]).toString("base64"),
    "x-file-name": encodeURIComponent("secret.pdf"),
    "x-file-mime-type": "application/pdf",
    ...extra,
  };
}

/** Lazily generated body so tests can see how much of it was pulled. */
function countedStream(totalBytes: number, chunkBytes = 64 * 1024) {
  const totalChunks = Math.ceil(totalBytes / chunkBytes);
  let pulled = 0;
  async function* chunks(): AsyncGenerator<Buffer> {
    for (let i = 0; i < totalChunks; i += 1) {
      pulled += 1;
      yield Buffer.alloc(Math.min(chunkBytes, totalBytes - i * chunkBytes), 0x7a);
    }
  }
  return { stream: Readable.from(chunks()), pulled: () => pulled, totalChunks };
}

test("POST attachments answers 413 for a body above the resolved limit without calling upload", async () => {
  let uploadCalled = false;
  const body = countedStream(8 * 1024 * 1024);
  const res = await dispatch({
    method: "POST",
    url: UPLOAD_URL,
    headers: uploadHeaders(),
    stream: body.stream,
    attachmentService: createAttachmentServiceStub({
      resolveMaxEncryptedUploadBytes: async () => 1024 * 1024,
      upload: async () => {
        uploadCalled = true;
        throw new Error("upload must not be reached");
      },
    }),
  });

  assert.equal(res.statusCode, 413);
  assert.equal(JSON.parse(res.body.toString()).error, "PAYLOAD_TOO_LARGE");
  assert.equal(uploadCalled, false);
  assert.ok(body.pulled() < body.totalChunks, "the request body must not be fully consumed");
});

test("POST attachments rejects early when Content-Length exceeds the resolved limit", async () => {
  const body = countedStream(2 * 1024 * 1024);
  const res = await dispatch({
    method: "POST",
    url: UPLOAD_URL,
    headers: uploadHeaders({ "content-length": String(2 * 1024 * 1024) }),
    stream: body.stream,
    attachmentService: createAttachmentServiceStub({
      resolveMaxEncryptedUploadBytes: async () => 1024,
    }),
  });

  assert.equal(res.statusCode, 413);
  assert.equal(body.pulled(), 0);
});

test("POST attachments accepts a streamed body exactly at the resolved limit", async () => {
  const limit = 1024 * 1024 + 17;
  let seenBody = new Uint8Array();
  const body = countedStream(limit);
  const res = await dispatch({
    method: "POST",
    url: UPLOAD_URL,
    headers: uploadHeaders({ "content-length": String(limit) }),
    stream: body.stream,
    attachmentService: createAttachmentServiceStub({
      resolveMaxEncryptedUploadBytes: async () => limit,
      upload: async (input) => {
        seenBody = input.encryptedBody;
        return {
          attachmentId: "1000000000000000003",
          name: input.fileName,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
        };
      },
    }),
  });

  assert.equal(res.statusCode, 201);
  assert.equal(seenBody.byteLength, limit);
  assert.ok(seenBody.every((byte) => byte === 0x7a));
});

test("POST attachments passes the favicon purpose when resolving the limit", async () => {
  let seenPurpose: string | undefined;
  const res = await dispatch({
    method: "POST",
    url: UPLOAD_URL,
    headers: uploadHeaders({ "x-attachment-purpose": "item-favicon" }),
    body: Uint8Array.from([1, 2, 3]),
    attachmentService: createAttachmentServiceStub({
      resolveMaxEncryptedUploadBytes: async (input) => {
        seenPurpose = input.purpose;
        return 1024;
      },
    }),
  });

  assert.equal(res.statusCode, 201);
  assert.equal(seenPurpose, "item-favicon");
});

test("POST attachments maps access errors raised while resolving the limit", async () => {
  const res = await dispatch({
    method: "POST",
    url: UPLOAD_URL,
    headers: uploadHeaders(),
    body: Uint8Array.from([1, 2, 3]),
    attachmentService: createAttachmentServiceStub({
      resolveMaxEncryptedUploadBytes: async () => {
        throw new AttachmentServiceError("FORBIDDEN", 403, "Vault access denied");
      },
    }),
  });

  assert.equal(res.statusCode, 403);
  assert.equal(JSON.parse(res.body.toString()).error, "FORBIDDEN");
});
