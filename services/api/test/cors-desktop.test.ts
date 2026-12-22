import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

import { TAURI_DESKTOP_ORIGINS, isTauriDesktopOrigin } from "../src/desktop-origins.ts";
import {
  createCorsMiddleware,
  resolveAllowOrigin,
} from "../src/middleware/cors.ts";

const DESKTOP_CORS = [
  "http://localhost:5173",
  ...TAURI_DESKTOP_ORIGINS,
].join(",");

async function preflight(
  corsConfig: string,
  requestOrigin: string,
): Promise<{ allowOrigin: string | undefined; allowCredentials: string | undefined }> {
  const headers = new Map<string, string>();
  const res = {
    statusCode: 200,
    writableEnded: false,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    end() {
      this.writableEnded = true;
    },
  };
  const ctx = {
    requestId: "cors-desktop",
    params: {},
    req: {
      method: "OPTIONS",
      headers: { origin: requestOrigin },
    } as IncomingMessage,
    res: res as unknown as ServerResponse,
  };
  await createCorsMiddleware(corsConfig)(ctx, async () => {});
  return {
    allowOrigin: headers.get("access-control-allow-origin"),
    allowCredentials: headers.get("access-control-allow-credentials"),
  };
}

test("isTauriDesktopOrigin recognizes Tauri v2 webview origins only", () => {
  for (const origin of TAURI_DESKTOP_ORIGINS) {
    assert.equal(isTauriDesktopOrigin(origin), true);
  }
  assert.equal(isTauriDesktopOrigin("http://localhost:5173"), false);
  assert.equal(isTauriDesktopOrigin("https://evil.example"), false);
});

test("resolveAllowOrigin allows configured desktop origins and rejects strangers", () => {
  for (const origin of TAURI_DESKTOP_ORIGINS) {
    assert.equal(resolveAllowOrigin(DESKTOP_CORS, origin), origin);
  }
  assert.equal(
    resolveAllowOrigin(DESKTOP_CORS, "http://localhost:5173"),
    "http://localhost:5173",
  );
  assert.equal(resolveAllowOrigin(DESKTOP_CORS, "https://evil.example"), undefined);
  assert.equal(resolveAllowOrigin(DESKTOP_CORS, "null"), undefined);
});

test("CORS middleware echoes desktop Origin and stays credentials-strict", async () => {
  for (const origin of TAURI_DESKTOP_ORIGINS) {
    const result = await preflight(DESKTOP_CORS, origin);
    assert.equal(result.allowOrigin, origin);
    assert.equal(
      result.allowCredentials,
      undefined,
      "must not open Access-Control-Allow-Credentials",
    );
  }

  const rejected = await preflight(DESKTOP_CORS, "https://random.example");
  assert.equal(rejected.allowOrigin, undefined);
  assert.equal(rejected.allowCredentials, undefined);
});

test("CORS allowlist never widens to * when desktop origins are configured", () => {
  assert.notEqual(resolveAllowOrigin(DESKTOP_CORS, "https://tauri.localhost"), "*");
  assert.equal(resolveAllowOrigin(DESKTOP_CORS, "https://other.example"), undefined);
});
