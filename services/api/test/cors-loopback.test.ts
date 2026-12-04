import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  areLoopbackEquivalentOrigins,
  createCorsMiddleware,
  resolveAllowOrigin,
} from "../src/middleware/cors.ts";

test("areLoopbackEquivalentOrigins treats localhost and 127.0.0.1 as equivalent", () => {
  assert.equal(
    areLoopbackEquivalentOrigins("http://localhost:8080", "http://127.0.0.1:8080"),
    true,
  );
  assert.equal(
    areLoopbackEquivalentOrigins("http://127.0.0.1:8080", "http://localhost:8080"),
    true,
  );
});

test("areLoopbackEquivalentOrigins rejects different ports, schemes, or non-loopback hosts", () => {
  assert.equal(
    areLoopbackEquivalentOrigins("http://localhost:8080", "http://127.0.0.1:9090"),
    false,
  );
  assert.equal(
    areLoopbackEquivalentOrigins("https://localhost:8080", "http://127.0.0.1:8080"),
    false,
  );
  assert.equal(
    areLoopbackEquivalentOrigins("http://localhost:8080", "http://example.com:8080"),
    false,
  );
  assert.equal(
    areLoopbackEquivalentOrigins("http://app.example.com", "http://127.0.0.1:8080"),
    false,
  );
  assert.equal(
    areLoopbackEquivalentOrigins("http://localhost.evil.com:8080", "http://127.0.0.1:8080"),
    false,
  );
});

test("resolveAllowOrigin echoes 127.0.0.1 when CORS lists localhost", () => {
  assert.equal(
    resolveAllowOrigin("http://localhost:8080", "http://127.0.0.1:8080"),
    "http://127.0.0.1:8080",
  );
  assert.equal(
    resolveAllowOrigin("http://127.0.0.1:8080", "http://localhost:8080"),
    "http://localhost:8080",
  );
  assert.equal(
    resolveAllowOrigin("http://localhost:8080", "http://localhost:8080"),
    "http://localhost:8080",
  );
});

test("resolveAllowOrigin does not broaden to unrelated hosts", () => {
  assert.equal(
    resolveAllowOrigin("http://localhost:8080", "http://192.168.1.10:8080"),
    undefined,
  );
  assert.equal(
    resolveAllowOrigin("https://app.example.com", "http://127.0.0.1:8080"),
    undefined,
  );
});

async function allowOriginFromMiddleware(
  corsConfig: string,
  requestOrigin: string,
): Promise<string | undefined> {
  const headers = new Map<string, string>();
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    end() {},
  };
  const ctx = {
    requestId: "cors-loopback",
    params: {},
    req: {
      method: "GET",
      headers: { origin: requestOrigin },
    } as IncomingMessage,
    res: res as unknown as ServerResponse,
  };
  await createCorsMiddleware(corsConfig)(ctx, async () => {});
  return headers.get("access-control-allow-origin");
}

test("CORS middleware allows setup status from 127.0.0.1 when configured for localhost", async () => {
  const allow = await allowOriginFromMiddleware(
    "http://localhost:8080",
    "http://127.0.0.1:8080",
  );
  assert.equal(allow, "http://127.0.0.1:8080");
});
