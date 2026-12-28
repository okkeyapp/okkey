import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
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

const config: ApiConfig = createTestApiConfig();
const BASE_URL = "/vaults/1000000000000000001/items/1000000000000000002/attachments";
const INTERNAL_TEXT = 'relation "attachments" does not exist at db-internal-host';

type Operation = "upload" | "download" | "delete";

const operations: Array<{
  operation: Operation;
  method: string;
  url: string;
  code: string;
  message: string;
}> = [
  {
    operation: "upload",
    method: "POST",
    url: BASE_URL,
    code: "ATTACHMENT_UPLOAD_FAILED",
    message: "Attachment upload failed",
  },
  {
    operation: "download",
    method: "GET",
    url: `${BASE_URL}/1000000000000000003`,
    code: "ATTACHMENT_DOWNLOAD_FAILED",
    message: "Attachment download failed",
  },
  {
    operation: "delete",
    method: "DELETE",
    url: `${BASE_URL}/1000000000000000003`,
    code: "ATTACHMENT_DELETE_FAILED",
    message: "Attachment delete failed",
  },
];

async function dispatch(input: { method: string; url: string; operation: Operation; thrown: unknown }) {
  const failing = async () => {
    throw input.thrown;
  };
  const attachmentService = {
    [input.operation]: failing,
    // Upload resolves the body size limit before reading the body; let it succeed
    // so the failure under test comes from the operation itself.
    resolveMaxEncryptedUploadBytes: async () => 3 * 1024 * 1024,
  } as unknown as AttachmentService;
  const app = createApiApp(config, loggerStub(), {
    attachmentService,
    sessionService: createSessionServiceStub(),
  });
  const headers: Record<string, string> = { authorization: "Bearer test-access-token" };
  if (input.method === "POST") {
    headers["x-encrypted-key"] = Buffer.from([1, 2, 3]).toString("base64");
    headers["x-file-name"] = encodeURIComponent("secret.pdf");
    headers["x-file-mime-type"] = "application/pdf";
    headers["x-file-size"] = "3";
  }
  const req = {
    method: input.method,
    url: input.url,
    headers,
    body: input.method === "POST" ? Uint8Array.from([4, 5, 6]) : undefined,
  } as IncomingMessage & { body?: Uint8Array };
  const res = new MockResponse();

  const originalWrite = process.stdout.write;
  const captured: string[] = [];
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    captured.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
    return true;
  }) as typeof process.stdout.write;
  try {
    await app.handler()(req, res as unknown as ServerResponse);
  } finally {
    process.stdout.write = originalWrite;
  }

  const logEntries: Array<Record<string, unknown>> = [];
  for (const line of captured.join("").split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      logEntries.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // Ignore non-JSON output.
    }
  }
  return { res, logEntries, rawLog: captured.join("") };
}

for (const op of operations) {
  test(`${op.operation} returns the fixed fallback message for unexpected errors`, async () => {
    const { res } = await dispatch({ ...op, thrown: new Error(INTERNAL_TEXT) });
    const raw = res.body.toString();
    const body = JSON.parse(raw) as { error: string; message: string };

    assert.equal(res.statusCode, 500);
    assert.equal(body.error, op.code);
    assert.equal(body.message, op.message);
    assert.equal(raw.includes("db-internal-host"), false);
    assert.equal(raw.includes("does not exist"), false);
  });

  test(`${op.operation} logs unexpected errors on the server`, async () => {
    const { res, logEntries, rawLog } = await dispatch({ ...op, thrown: new Error(INTERNAL_TEXT) });

    assert.equal(res.statusCode, 500);
    assert.ok(rawLog.includes("db-internal-host"));
    const entry = logEntries.find((item) => item.code === op.code);
    assert.ok(entry, "expected a log entry with the fallback code");
    assert.equal(entry.error, INTERNAL_TEXT);
    assert.equal(typeof entry.requestId, "string");
    assert.equal(typeof entry.stack, "string");
  });

  test(`${op.operation} returns the fallback message for non-Error thrown values`, async () => {
    const { res, logEntries } = await dispatch({ ...op, thrown: "raw-internal-host-failure" });
    const raw = res.body.toString();
    const body = JSON.parse(raw) as { error: string; message: string };

    assert.equal(res.statusCode, 500);
    assert.equal(body.error, op.code);
    assert.equal(body.message, op.message);
    assert.equal(raw.includes("raw-internal-host-failure"), false);
    const entry = logEntries.find((item) => item.code === op.code);
    assert.ok(entry);
    assert.equal(entry.error, "raw-internal-host-failure");
  });

  test(`${op.operation} returns AttachmentServiceError unchanged and does not log it`, async () => {
    const { res, logEntries } = await dispatch({
      ...op,
      thrown: new AttachmentServiceError("ATTACHMENT_NOT_FOUND", 404, "Attachment was not found"),
    });
    const body = JSON.parse(res.body.toString()) as { error: string; message: string };

    assert.equal(res.statusCode, 404);
    assert.equal(body.error, "ATTACHMENT_NOT_FOUND");
    assert.equal(body.message, "Attachment was not found");
    assert.equal(logEntries.some((item) => item.code === op.code), false);
  });
}
