import assert from "node:assert/strict";
import test from "node:test";

import { loadConfig } from "../src/config.ts";
import { TAURI_DESKTOP_ORIGINS } from "../src/desktop-origins.ts";
import { createTestApiConfig } from "./test-api-config.ts";

function withEnv(vars: Record<string, string | undefined>, run: () => void): void {
  const snapshot = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    snapshot.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    run();
  } finally {
    for (const [key, value] of snapshot.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test("WEBAUTHN_ORIGINS can include Tauri desktop origins via configuration", () => {
  const configured = ["http://localhost:5173", ...TAURI_DESKTOP_ORIGINS].join(",");
  withEnv(
    {
      WEBAUTHN_ORIGINS: configured,
      OKKEY_SALES_EMAIL: "sales@okkey.test",
    },
    () => {
      const cfg = loadConfig();
      assert.equal(cfg.webauthnOrigins.includes("http://localhost:5173"), true);
      for (const origin of TAURI_DESKTOP_ORIGINS) {
        assert.equal(
          cfg.webauthnOrigins.includes(origin),
          true,
          `expected ${origin} in webauthnOrigins`,
        );
      }
      assert.equal(cfg.webauthnOrigins.includes("https://evil.example"), false);
    },
  );
});

test("WebAuthn origin allow-list stays closed unless desktop origins are configured", () => {
  withEnv(
    {
      WEBAUTHN_ORIGINS: "http://localhost:5173",
      OKKEY_SALES_EMAIL: "sales@okkey.test",
    },
    () => {
      const cfg = loadConfig();
      assert.deepEqual(cfg.webauthnOrigins, ["http://localhost:5173"]);
      for (const origin of TAURI_DESKTOP_ORIGINS) {
        assert.equal(cfg.webauthnOrigins.includes(origin), false);
      }
    },
  );
});

test("test config helper can pin desktop WebAuthn origins for ceremonies", () => {
  const cfg = createTestApiConfig({
    webauthnOrigins: ["https://tauri.localhost", "http://localhost:5173"],
  });
  assert.deepEqual(cfg.webauthnOrigins, [
    "https://tauri.localhost",
    "http://localhost:5173",
  ]);
  assert.equal(cfg.webauthnOrigins.includes("https://random.example"), false);
});
