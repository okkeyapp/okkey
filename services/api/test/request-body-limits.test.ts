import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import {
  DEFAULT_JSON_BODY_MAX_BYTES,
  HttpRequestError,
  isRequestBodyTooLargeError,
  readJsonBody,
  readJsonBodyLimited,
  readRawBodyLimited,
} from "../src/http.ts";

const MIB = 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;

interface GeneratedRequest {
  req: IncomingMessage;
  pulledChunks: () => number;
  totalChunks: number;
}

/** Request whose body is produced lazily so tests can see how much of it was read. */
function generatedRequest(
  totalBytes: number,
  options: { headers?: Record<string, string>; fill?: number } = {},
): GeneratedRequest {
  const totalChunks = Math.ceil(totalBytes / CHUNK_BYTES);
  let pulled = 0;
  async function* chunks(): AsyncGenerator<Buffer> {
    for (let i = 0; i < totalChunks; i += 1) {
      pulled += 1;
      const size = Math.min(CHUNK_BYTES, totalBytes - i * CHUNK_BYTES);
      yield Buffer.alloc(size, options.fill ?? 0x61);
    }
  }
  const req = Object.assign(Readable.from(chunks()), {
    headers: options.headers ?? {},
  }) as unknown as IncomingMessage;
  return { req, pulledChunks: () => pulled, totalChunks };
}

/** JSON document `{"data":"aaa..."}` of exactly `totalBytes` bytes, split into chunks. */
function jsonRequest(totalBytes: number, headers: Record<string, string> = {}): GeneratedRequest {
  const prefix = Buffer.from('{"data":"');
  const suffix = Buffer.from('"}');
  const fillBytes = totalBytes - prefix.length - suffix.length;
  const body = Buffer.concat([prefix, Buffer.alloc(fillBytes, 0x61), suffix]);
  const totalChunks = Math.ceil(body.length / CHUNK_BYTES);
  let pulled = 0;
  async function* chunks(): AsyncGenerator<Buffer> {
    for (let offset = 0; offset < body.length; offset += CHUNK_BYTES) {
      pulled += 1;
      yield body.subarray(offset, offset + CHUNK_BYTES);
    }
  }
  const req = Object.assign(Readable.from(chunks()), { headers }) as unknown as IncomingMessage;
  return { req, pulledChunks: () => pulled, totalChunks };
}

function assertBodyTooLarge(error: unknown): true {
  assert.ok(error instanceof HttpRequestError, "expected HttpRequestError");
  assert.equal(error.statusCode, 413);
  assert.equal(error.code, "PAYLOAD_TOO_LARGE");
  assert.ok(isRequestBodyTooLargeError(error));
  return true;
}

test("DEFAULT_JSON_BODY_MAX_BYTES is 1 MiB", () => {
  assert.equal(DEFAULT_JSON_BODY_MAX_BYTES, MIB);
});

test("readJsonBody parses a body within the default limit", async () => {
  const { req } = jsonRequest(512 * 1024);
  const parsed = await readJsonBody<{ data: string }>(req);
  assert.equal(parsed.data.length, 512 * 1024 - '{"data":""}'.length);
});

test("readJsonBody accepts a body of exactly the default limit", async () => {
  const { req } = jsonRequest(DEFAULT_JSON_BODY_MAX_BYTES);
  const parsed = await readJsonBody<{ data: string }>(req);
  assert.equal(typeof parsed.data, "string");
});

test("readJsonBody returns an empty object for an empty body", async () => {
  const { req } = generatedRequest(0);
  assert.deepEqual(await readJsonBody(req), {});
});

test("readJsonBody rejects a body over the default limit with 413 and stops reading early", async () => {
  const { req, pulledChunks, totalChunks } = jsonRequest(8 * MIB);
  await assert.rejects(() => readJsonBody(req), assertBodyTooLarge);
  // The limit is 16 chunks; allow a few chunks of read-ahead but never the whole 8 MiB.
  assert.ok(
    pulledChunks() < totalChunks / 2,
    `expected early stop, pulled ${pulledChunks()} of ${totalChunks} chunks`,
  );
});

test("readJsonBody does not destroy the request stream when aborting", async () => {
  const { req } = jsonRequest(4 * MIB);
  await assert.rejects(() => readJsonBody(req), assertBodyTooLarge);
  assert.equal((req as unknown as Readable).destroyed, false);
});

test("readJsonBody rejects early when Content-Length already exceeds the limit", async () => {
  const { req, pulledChunks } = jsonRequest(2 * MIB, { "content-length": String(2 * MIB) });
  await assert.rejects(() => readJsonBody(req), assertBodyTooLarge);
  assert.equal(pulledChunks(), 0);
});

test("readJsonBody does not trust a small Content-Length when the stream is larger", async () => {
  const { req } = jsonRequest(3 * MIB, { "content-length": "10" });
  await assert.rejects(() => readJsonBody(req), assertBodyTooLarge);
});

test("readJsonBody still reports invalid JSON as a non-413 error", async () => {
  const req = Object.assign(Readable.from([Buffer.from("{not json")]), {
    headers: {},
  }) as unknown as IncomingMessage;
  await assert.rejects(
    () => readJsonBody(req),
    (error: unknown) => error instanceof SyntaxError && !isRequestBodyTooLargeError(error),
  );
});

test("readJsonBody enforces the default limit on mocked string and object bodies", async () => {
  const oversizedString = JSON.stringify({ data: "a".repeat(DEFAULT_JSON_BODY_MAX_BYTES) });
  await assert.rejects(
    () => readJsonBody({ headers: {}, body: oversizedString } as unknown as IncomingMessage),
    assertBodyTooLarge,
  );
  await assert.rejects(
    () =>
      readJsonBody({
        headers: {},
        body: { data: "a".repeat(DEFAULT_JSON_BODY_MAX_BYTES) },
      } as unknown as IncomingMessage),
    assertBodyTooLarge,
  );
  const small = await readJsonBody<{ ok: boolean }>({
    headers: {},
    body: { ok: true },
  } as unknown as IncomingMessage);
  assert.deepEqual(small, { ok: true });
});

test("readJsonBodyLimited with an explicit larger limit accepts a body above 1 MiB", async () => {
  const { req } = jsonRequest(3 * MIB);
  const parsed = await readJsonBodyLimited<{ data: string }>(req, 4 * MIB);
  assert.ok(parsed.data.length > 2 * MIB);
});

test("readJsonBodyLimited with an explicit limit rejects larger bodies with 413 by default", async () => {
  const { req, pulledChunks, totalChunks } = jsonRequest(6 * MIB);
  await assert.rejects(() => readJsonBodyLimited(req, 2 * MIB), assertBodyTooLarge);
  assert.ok(pulledChunks() < totalChunks);
});

test("readJsonBodyLimited can map oversized bodies to a custom error", async () => {
  const { req } = jsonRequest(2 * MIB);
  await assert.rejects(
    () =>
      readJsonBodyLimited(req, MIB, {
        createTooLargeError: () =>
          new HttpRequestError(400, "PACKAGE_TOO_LARGE", "Request body exceeds the size limit"),
      }),
    (error: unknown) =>
      error instanceof HttpRequestError &&
      error.statusCode === 400 &&
      error.code === "PACKAGE_TOO_LARGE" &&
      !isRequestBodyTooLargeError(error),
  );
});

test("isRequestBodyTooLargeError only matches the body-too-large error", () => {
  assert.equal(isRequestBodyTooLargeError(new Error("x")), false);
  assert.equal(isRequestBodyTooLargeError(new HttpRequestError(400, "BAD_REQUEST", "x")), false);
  assert.equal(isRequestBodyTooLargeError(new HttpRequestError(413, "FILE_TOO_LARGE", "x")), false);
  assert.equal(isRequestBodyTooLargeError(new HttpRequestError(413, "PAYLOAD_TOO_LARGE", "x")), true);
  assert.equal(isRequestBodyTooLargeError(undefined), false);
});

test("readRawBodyLimited returns a body exactly at the cap intact", async () => {
  const cap = 5 * CHUNK_BYTES + 123;
  const { req } = generatedRequest(cap, { fill: 0x42 });
  const body = await readRawBodyLimited(req, cap);
  assert.equal(body.byteLength, cap);
  assert.ok(body.every((byte) => byte === 0x42));
});

test("readRawBodyLimited aborts with 413 and stops early when the cap is exceeded", async () => {
  const cap = 4 * CHUNK_BYTES;
  const { req, pulledChunks, totalChunks } = generatedRequest(64 * CHUNK_BYTES);
  await assert.rejects(() => readRawBodyLimited(req, cap), assertBodyTooLarge);
  assert.ok(
    pulledChunks() < totalChunks / 2,
    `expected early stop, pulled ${pulledChunks()} of ${totalChunks} chunks`,
  );
});

test("readRawBodyLimited rejects one byte over the cap", async () => {
  const cap = 3 * CHUNK_BYTES;
  const { req } = generatedRequest(cap + 1);
  await assert.rejects(() => readRawBodyLimited(req, cap), assertBodyTooLarge);
});

test("readRawBodyLimited rejects early on Content-Length and enforces the cap on mocked bodies", async () => {
  const { req, pulledChunks } = generatedRequest(10 * CHUNK_BYTES, {
    headers: { "content-length": String(10 * CHUNK_BYTES) },
  });
  await assert.rejects(() => readRawBodyLimited(req, CHUNK_BYTES), assertBodyTooLarge);
  assert.equal(pulledChunks(), 0);

  await assert.rejects(
    () =>
      readRawBodyLimited(
        { headers: {}, body: Uint8Array.from([1, 2, 3, 4]) } as unknown as IncomingMessage,
        3,
      ),
    assertBodyTooLarge,
  );
  const mocked = await readRawBodyLimited(
    { headers: {}, body: Uint8Array.from([1, 2, 3]) } as unknown as IncomingMessage,
    3,
  );
  assert.deepEqual(mocked, Uint8Array.from([1, 2, 3]));
});
