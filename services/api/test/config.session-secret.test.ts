import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import test from "node:test";
import { loadConfig, type ApiConfig } from "../src/config.ts";
import { createResolveAuthenticatedSession } from "../src/routes/auth-context.ts";
import type { SessionService } from "../src/session/service.ts";

const STRONG_SECRET = "test-session-secret-0123456789abcdef";
const DEV_DEFAULT = "dev-session-secret";

function withEnv<T>(vars: Record<string, string | undefined>, run: () => T): T {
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
    return run();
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

/**
 * Baseline env for every case. Empty strings (not deletes) keep a local `.env` from
 * repopulating keys, because loadEnvFile only fills undefined keys.
 */
function baseEnv(extra: Record<string, string | undefined>): Record<string, string | undefined> {
  return {
    NODE_ENV: "",
    DEPLOY_ENV: "",
    SESSION_SECRET: "",
    JWT_SECRET: "",
    ALLOW_HEADER_USER_ID_AUTH: "",
    CRYPTO_ALLOWED_PROFILE_VERSIONS: "",
    CRYPTO_ROLLOUT_MODE: "",
    OKKEY_SALES_EMAIL: "",
    ...extra,
  };
}

function loadWith(extra: Record<string, string | undefined>): ApiConfig {
  return withEnv(baseEnv(extra), () => loadConfig());
}

const SECRET_ERROR = /SESSION_SECRET/;

test("DEPLOY_ENV=prod rejects a missing, empty, short, or default session secret", () => {
  for (const secret of ["", "short-secret", DEV_DEFAULT]) {
    assert.throws(
      () => loadWith({ DEPLOY_ENV: "prod", SESSION_SECRET: secret }),
      SECRET_ERROR,
      `secret=${JSON.stringify(secret)}`,
    );
  }
});

test("session secret error mentions alias, length, default, and generation hint without the value", () => {
  const secret = "leaky-short-value";
  try {
    loadWith({ DEPLOY_ENV: "prod", SESSION_SECRET: secret });
    assert.fail("expected loadConfig to throw");
  } catch (error) {
    assert.ok(error instanceof Error);
    assert.match(error.message, /SESSION_SECRET/);
    assert.match(error.message, /JWT_SECRET/);
    assert.match(error.message, /at least 32 characters/);
    assert.match(error.message, /development default/);
    assert.match(error.message, /openssl rand -hex 32/);
    assert.ok(!error.message.includes(secret));
  }
});

test("NODE_ENV=production with explicit DEPLOY_ENV=dev rejects a short or default secret", () => {
  for (const secret of ["short-secret", DEV_DEFAULT, ""]) {
    assert.throws(
      () =>
        loadWith({
          NODE_ENV: "production",
          DEPLOY_ENV: "dev",
          SESSION_SECRET: secret,
        }),
      SECRET_ERROR,
      `secret=${JSON.stringify(secret)}`,
    );
  }
});

test("NODE_ENV=production with DEPLOY_ENV unset and no secret throws", () => {
  assert.throws(
    () => loadWith({ NODE_ENV: "production", DEPLOY_ENV: "", SESSION_SECRET: "" }),
    SECRET_ERROR,
  );
});

test("DEPLOY_ENV=prod enforces the 32 character boundary on the trimmed secret", () => {
  const exact = "a".repeat(32);
  const cfg = loadWith({ DEPLOY_ENV: "prod", SESSION_SECRET: exact });
  assert.equal(cfg.sessionSecret, exact);

  assert.throws(
    () => loadWith({ DEPLOY_ENV: "prod", SESSION_SECRET: "a".repeat(31) }),
    SECRET_ERROR,
  );
  assert.throws(
    () => loadWith({ DEPLOY_ENV: "prod", SESSION_SECRET: `  ${"a".repeat(31)}  ` }),
    SECRET_ERROR,
  );
  assert.throws(
    () => loadWith({ DEPLOY_ENV: "prod", SESSION_SECRET: ` ${DEV_DEFAULT}${" ".repeat(20)}` }),
    SECRET_ERROR,
  );
});

test("a valid secret is stored as provided, without trimming", () => {
  const padded = ` ${"b".repeat(32)} `;
  const cfg = loadWith({ DEPLOY_ENV: "prod", SESSION_SECRET: padded });
  assert.equal(cfg.sessionSecret, padded);
});

test("JWT_SECRET alias satisfies the check when SESSION_SECRET is unset", () => {
  const cfg = withEnv(
    baseEnv({ DEPLOY_ENV: "prod", SESSION_SECRET: undefined, JWT_SECRET: STRONG_SECRET }),
    () => loadConfig(),
  );
  // A local .env that defines SESSION_SECRET would take precedence; both are valid here.
  assert.ok(cfg.sessionSecret.trim().length >= 32);
});

test("development and DEPLOY_ENV=dev keep the development fallback secret", () => {
  for (const extra of [
    { NODE_ENV: "development" },
    { DEPLOY_ENV: "dev" },
    { NODE_ENV: "development", DEPLOY_ENV: "dev" },
  ]) {
    const cfg = withEnv(
      baseEnv({ ...extra, SESSION_SECRET: undefined, JWT_SECRET: undefined }),
      () => loadConfig(),
    );
    assert.equal(cfg.sessionSecret, DEV_DEFAULT);
  }
});

test("allowHeaderUserIdAuth is false for DEPLOY_ENV=prod regardless of NODE_ENV or opt-in", () => {
  for (const nodeEnv of ["", "development", "test"]) {
    for (const optIn of ["", "true"]) {
      const cfg = loadWith({
        NODE_ENV: nodeEnv,
        DEPLOY_ENV: "prod",
        SESSION_SECRET: STRONG_SECRET,
        CRYPTO_ROLLOUT_MODE: "strict",
        ALLOW_HEADER_USER_ID_AUTH: optIn,
      });
      assert.equal(cfg.deployEnv, "prod");
      assert.equal(cfg.allowHeaderUserIdAuth, false, `NODE_ENV=${nodeEnv} optIn=${optIn}`);
    }
  }
});

test("allowHeaderUserIdAuth keeps existing behaviour outside prod", () => {
  const dev = loadWith({
    NODE_ENV: "development",
    DEPLOY_ENV: "dev",
    SESSION_SECRET: STRONG_SECRET,
  });
  assert.equal(dev.allowHeaderUserIdAuth, true);

  const productionWithoutOptIn = loadWith({
    NODE_ENV: "production",
    DEPLOY_ENV: "dev",
    SESSION_SECRET: STRONG_SECRET,
  });
  assert.equal(productionWithoutOptIn.allowHeaderUserIdAuth, false);

  const productionOptIn = loadWith({
    NODE_ENV: "production",
    DEPLOY_ENV: "dev",
    SESSION_SECRET: STRONG_SECRET,
    ALLOW_HEADER_USER_ID_AUTH: "true",
  });
  assert.equal(productionOptIn.allowHeaderUserIdAuth, true);
});

function headerRequest(userId: string): IncomingMessage {
  return { headers: { "x-user-id": userId } } as unknown as IncomingMessage;
}

const nullSessionService = {
  async resolveAccessToken() {
    return null;
  },
} as unknown as SessionService;

test("session resolver ignores X-User-Id when config comes from DEPLOY_ENV=prod", async () => {
  const cfg = loadWith({
    NODE_ENV: "",
    DEPLOY_ENV: "prod",
    SESSION_SECRET: STRONG_SECRET,
    CRYPTO_ROLLOUT_MODE: "strict",
    ALLOW_HEADER_USER_ID_AUTH: "true",
  });
  const resolve = createResolveAuthenticatedSession(cfg, nullSessionService);
  assert.equal(await resolve(headerRequest("user-1")), null);
});

test("session resolver accepts X-User-Id in development", async () => {
  const cfg = loadWith({ NODE_ENV: "development", DEPLOY_ENV: "dev" });
  const resolve = createResolveAuthenticatedSession(cfg, nullSessionService);
  const session = await resolve(headerRequest("user-1"));
  assert.equal(session?.userId, "user-1");
});
