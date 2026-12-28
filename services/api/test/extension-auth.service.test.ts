import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  ExtensionAuthService,
  isAllowedExtensionRedirectUri,
} from "../src/extension-auth/service.ts";

function sha256Base64Url(input: string): string {
  return createHash("sha256")
    .update(input, "utf8")
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/u, "");
}

function memoryRedis(options: { yieldInGetAndDel?: boolean } = {}) {
  const store = new Map<string, { value: string; expiresAt: number }>();
  const yieldToEventLoop = async (): Promise<void> => {
    if (options.yieldInGetAndDel) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
  };
  return {
    store,
    async setWithTtl(key: string, value: string, ttlSeconds: number): Promise<void> {
      store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
    },
    async get(key: string): Promise<string | null> {
      await yieldToEventLoop();
      const row = store.get(key);
      if (!row) return null;
      if (Date.now() >= row.expiresAt) {
        store.delete(key);
        return null;
      }
      return row.value;
    },
    async del(key: string): Promise<number> {
      await yieldToEventLoop();
      return store.delete(key) ? 1 : 0;
    },
    // Atomic: no await between the read and the delete.
    async getDel(key: string): Promise<string | null> {
      const row = store.get(key);
      store.delete(key);
      if (!row || Date.now() >= row.expiresAt) {
        return null;
      }
      return row.value;
    },
  };
}

test("isAllowedExtensionRedirectUri accepts extension schemes", () => {
  assert.equal(
    isAllowedExtensionRedirectUri("chrome-extension://abcdefghijklmnop/auth-callback.html"),
    true,
  );
  assert.equal(
    isAllowedExtensionRedirectUri("moz-extension://uuid-here/auth-callback.html"),
    true,
  );
  assert.equal(
    isAllowedExtensionRedirectUri("https://abcdefghijklmnop.chromiumapp.org/"),
    true,
  );
  assert.equal(isAllowedExtensionRedirectUri("https://evil.example/callback"), false);
  assert.equal(isAllowedExtensionRedirectUri("http://localhost:5173/callback"), false);
  assert.equal(
    isAllowedExtensionRedirectUri("chrome-extension://invalid/auth-callback.html"),
    false,
  );
  assert.equal(
    isAllowedExtensionRedirectUri("chrome-extension://abcdefghijklmnop/other.html"),
    false,
  );
});

test("issue + exchange auth code with PKCE S256", async () => {
  const redis = memoryRedis();
  const service = new ExtensionAuthService({
    redis,
    sessionService: {
      async createSession(userId: string) {
        return {
          accessToken: `tok-${userId}`,
          expiresAt: "2099-01-01T00:00:00.000Z",
        };
      },
    },
    generateCode: () => "test-auth-code",
  });

  const verifier = "a".repeat(64);
  const challenge = sha256Base64Url(verifier);
  const redirectUri = "chrome-extension://abc123/auth-callback.html";

  const issued = await service.issueAuthCode({
    userId: "user-1",
    clientId: "okkey_extension",
    redirectUri,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
  });
  assert.equal(issued.code, "test-auth-code");

  const token = await service.exchangeAuthCode({
    clientId: "okkey_extension",
    redirectUri,
    code: issued.code,
    codeVerifier: verifier,
  });
  assert.equal(token.accessToken, "tok-user-1");
  assert.equal(token.userId, "user-1");
  assert.equal(token.tokenType, "Bearer");

  // One-time use
  await assert.rejects(
    () =>
      service.exchangeAuthCode({
        clientId: "okkey_extension",
        redirectUri,
        code: issued.code,
        codeVerifier: verifier,
      }),
    (err: unknown) => err instanceof Error && err.message.includes("invalid or expired"),
  );
});

test("rejects bad PKCE verifier", async () => {
  const redis = memoryRedis();
  const service = new ExtensionAuthService({
    redis,
    sessionService: {
      async createSession() {
        return { accessToken: "x", expiresAt: "2099-01-01T00:00:00.000Z" };
      },
    },
    generateCode: () => "code-2",
  });
  const redirectUri = "chrome-extension://abc123/auth-callback.html";
  const challenge = sha256Base64Url("b".repeat(64));
  await service.issueAuthCode({
    userId: "user-1",
    clientId: "okkey_extension",
    redirectUri,
    codeChallenge: challenge,
  });
  await assert.rejects(
    () =>
      service.exchangeAuthCode({
        clientId: "okkey_extension",
        redirectUri,
        code: "code-2",
        codeVerifier: "c".repeat(64),
      }),
    (err: unknown) => err instanceof Error && /PKCE/.test(err.message),
  );
});

test("exchange of a capped code does not mint a longer session", async () => {
  const redis = memoryRedis();
  const cap = new Date(Date.now() + 30_000).toISOString();
  let seenTtl: number | undefined;
  const service = new ExtensionAuthService({
    redis,
    sessionService: {
      async createSession(_userId: string, options?: { ttlSeconds?: number }) {
        seenTtl = options?.ttlSeconds;
        return {
          accessToken: "capped",
          expiresAt: cap,
          scope: null,
        };
      },
    },
    generateCode: () => "capped-code",
    now: () => new Date(),
  });
  const verifier = "b".repeat(64);
  const challenge = sha256Base64Url(verifier);
  const redirectUri = "chrome-extension://abc123/auth-callback.html";
  await service.issueAuthCode({
    userId: "user-1",
    clientId: "okkey_extension",
    redirectUri,
    codeChallenge: challenge,
    expiresAtCap: cap,
  });
  await service.exchangeAuthCode({
    clientId: "okkey_extension",
    redirectUri,
    code: "capped-code",
    codeVerifier: verifier,
  });
  assert.equal(typeof seenTtl, "number");
  assert.ok((seenTtl ?? 0) <= 30);
  assert.ok((seenTtl ?? 0) >= 1);
});

const TEST_REDIRECT = "chrome-extension://abc123/auth-callback.html";

function makeService(redis: ReturnType<typeof memoryRedis>, code: string) {
  let sessions = 0;
  const service = new ExtensionAuthService({
    redis,
    sessionService: {
      async createSession(userId: string) {
        sessions += 1;
        return { accessToken: `tok-${userId}-${sessions}`, expiresAt: "2099-01-01T00:00:00.000Z" };
      },
    },
    generateCode: () => code,
  });
  return { service, sessionCount: () => sessions };
}

function exchangeInput(code: string, verifier: string) {
  return {
    clientId: "okkey_extension",
    redirectUri: TEST_REDIRECT,
    code,
    codeVerifier: verifier,
  };
}

test("concurrent exchanges of the same code succeed exactly once", async () => {
  const redis = memoryRedis({ yieldInGetAndDel: true });
  const { service, sessionCount } = makeService(redis, "concurrent-code");
  const verifier = "d".repeat(64);
  await service.issueAuthCode({
    userId: "user-1",
    clientId: "okkey_extension",
    redirectUri: TEST_REDIRECT,
    codeChallenge: sha256Base64Url(verifier),
  });

  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      service.exchangeAuthCode(exchangeInput("concurrent-code", verifier)),
    ),
  );
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 4);
  for (const r of rejected) {
    assert.ok(r.reason instanceof Error);
    assert.equal((r.reason as { code?: string }).code, "EXTENSION_AUTH_INVALID_CODE");
    assert.match(r.reason.message, /invalid or expired authorization code/);
  }
  assert.equal(sessionCount(), 1);
});

test("rejects a same-length wrong verifier and consumes the code", async () => {
  const redis = memoryRedis();
  const { service, sessionCount } = makeService(redis, "wrong-verifier-code");
  await service.issueAuthCode({
    userId: "user-1",
    clientId: "okkey_extension",
    redirectUri: TEST_REDIRECT,
    codeChallenge: sha256Base64Url("e".repeat(64)),
  });
  await assert.rejects(
    () => service.exchangeAuthCode(exchangeInput("wrong-verifier-code", "f".repeat(64))),
    (err: unknown) =>
      (err as { code?: string }).code === "EXTENSION_AUTH_INVALID_VERIFIER" &&
      (err as Error).message === "PKCE verification failed",
  );
  assert.equal(redis.store.size, 0);
  assert.equal(sessionCount(), 0);
});

test("rejects stored challenges of a different length without throwing RangeError", async () => {
  const verifier = "g".repeat(64);
  const expected = sha256Base64Url(verifier);
  const variants: Array<[string, unknown]> = [
    ["shorter", expected.slice(0, expected.length - 5)],
    ["longer", `${expected}extra`],
    ["empty", ""],
    ["missing", undefined],
    ["non-string", 12345],
  ];
  for (const [label, challenge] of variants) {
    const redis = memoryRedis();
    const code = `len-code-${label}`;
    const { service, sessionCount } = makeService(redis, code);
    redis.store.set(`auth:extension:code:${code}`, {
      value: JSON.stringify({
        userId: "user-1",
        clientId: "okkey_extension",
        redirectUri: TEST_REDIRECT,
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
        createdAt: new Date().toISOString(),
      }),
      expiresAt: Date.now() + 60_000,
    });
    await assert.rejects(
      () => service.exchangeAuthCode(exchangeInput(code, verifier)),
      (err: unknown) =>
        !(err instanceof RangeError) &&
        (err as { code?: string }).code === "EXTENSION_AUTH_INVALID_VERIFIER" &&
        (err as { statusCode?: number }).statusCode === 400 &&
        (err as Error).message === "PKCE verification failed",
      label,
    );
    assert.equal(sessionCount(), 0, label);
  }
});

test("matching PKCE exchange returns a session and a second exchange fails", async () => {
  const redis = memoryRedis();
  const { service, sessionCount } = makeService(redis, "normal-code");
  const verifier = "h".repeat(64);
  await service.issueAuthCode({
    userId: "user-2",
    clientId: "okkey_extension",
    redirectUri: TEST_REDIRECT,
    codeChallenge: sha256Base64Url(verifier),
  });
  const token = await service.exchangeAuthCode(exchangeInput("normal-code", verifier));
  assert.equal(token.userId, "user-2");
  assert.equal(token.tokenType, "Bearer");
  assert.equal(sessionCount(), 1);
  await assert.rejects(
    () => service.exchangeAuthCode(exchangeInput("normal-code", verifier)),
    (err: unknown) => (err as { code?: string }).code === "EXTENSION_AUTH_INVALID_CODE",
  );
  assert.equal(sessionCount(), 1);
});
