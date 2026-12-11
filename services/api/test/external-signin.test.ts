import assert from "node:assert/strict";
import test from "node:test";

import { hasPlanFeature, PLAN_FEATURE_MATRIX, PLAN_FEATURES } from "@okkey/types";

import { AuthService } from "../src/auth/service.ts";
import { buildEnterprisePluginContext } from "../src/plugins/create-context.ts";
import {
  ExternalSignInError,
  beginExternalSignIn,
  externalIdentitiesShareBinding,
  externalIdentityBindingKey,
  type ExternalIdentity,
} from "../src/plugins/external-signin.ts";
import type { ApiEnterprisePlugin, ApiEnterprisePluginContext } from "../src/plugins/types.ts";
import { buildPluginConfig } from "../src/plugins/plugin-config.ts";
import { TwoFactorService } from "../src/two-factor/service.ts";
import { createTestApiConfig } from "./test-api-config.ts";

class InMemoryRedis {
  private readonly values = new Map<string, string>();
  private readonly counters = new Map<string, number>();

  async setWithTtl(key: string, value: string, _ttlSeconds: number): Promise<void> {
    this.values.set(key, value);
  }

  async setIfNotExistsWithTtl(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (this.values.has(key)) {
      return false;
    }
    await this.setWithTtl(key, value, ttlSeconds);
    return true;
  }

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async del(key: string): Promise<number> {
    return this.values.delete(key) ? 1 : 0;
  }

  async incr(key: string): Promise<number> {
    const current = this.values.has(key)
      ? Number(this.values.get(key) ?? "0")
      : (this.counters.get(key) ?? 0);
    const next = current + 1;
    this.counters.set(key, next);
    this.values.set(key, String(next));
    return next;
  }

  async expire(_key: string, _seconds: number): Promise<boolean> {
    return true;
  }

  async ttl(key: string): Promise<number> {
    return this.values.has(key) || this.counters.has(key) ? 60 : -2;
  }
}

const USER_ID = "user-ext-1";
const USER_EMAIL = "ada@example.com";
const IDENTITY: ExternalIdentity = {
  issuer: "https://idp.example.com",
  subject: "sub-ada-001",
  email: "ada@example.com",
};

async function setupAuth(options?: { twoFactor?: boolean; userEmail?: string }) {
  const redis = new InMemoryRedis();
  let twoFactor = options?.twoFactor ?? false;
  let authStateSeq = 0;
  let challengeSeq = 0;
  const email = options?.userEmail ?? USER_EMAIL;
  const users = {
    findByEmail: async (lookup: string) =>
      lookup.toLowerCase() === email.toLowerCase()
        ? {
            id: USER_ID,
            email,
            publicKey: "pk",
            publicPqKey: null,
            locale: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          }
        : null,
    findById: async (id: string) =>
      id === USER_ID
        ? {
            id: USER_ID,
            email,
            publicKey: "pk",
            publicPqKey: null,
            locale: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          }
        : null,
    isTwoFactorEnabled: async () => twoFactor,
    hasAnyUsers: async () => true,
  };
  const config = createTestApiConfig();
  const authService = new AuthService({
    redis,
    users,
    emailTemplates: { sendAuthEmailCode: async () => {} },
    config,
    generateAuthStateId: () => {
      authStateSeq += 1;
      return `auth-state-${authStateSeq}`;
    },
    generateCode: () => "123456",
    generateId: () => {
      challengeSeq += 1;
      return `challenge-${challengeSeq}`;
    },
  });
  return {
    authService,
    redis,
    config,
    setTwoFactor: (value: boolean) => {
      twoFactor = value;
    },
    users,
  };
}

test("plan feature sso/scim: off on FREE/PREMIUM/TEAM, on on ENTERPRISE", () => {
  for (const feature of ["sso", "scim"] as const) {
    assert.equal(PLAN_FEATURES.includes(feature), true, feature);
    assert.equal(PLAN_FEATURE_MATRIX.FREE[feature], false, feature);
    assert.equal(PLAN_FEATURE_MATRIX.PREMIUM[feature], false, feature);
    assert.equal(PLAN_FEATURE_MATRIX.TEAM[feature], false, feature);
    assert.equal(PLAN_FEATURE_MATRIX.ENTERPRISE[feature], true, feature);
    assert.equal(hasPlanFeature("FREE", feature), false, feature);
    assert.equal(hasPlanFeature("ENTERPRISE", feature), true, feature);
    assert.equal(
      hasPlanFeature("FREE", feature, {
        deploymentMode: "self_hosted",
        enterpriseModulesActive: true,
      }),
      true,
      feature,
    );
    assert.equal(
      hasPlanFeature("ENTERPRISE", feature, {
        deploymentMode: "self_hosted",
        enterpriseModulesActive: false,
      }),
      false,
      feature,
    );
  }
});

test("binding key is issuer+subject only; email change does not rebind", () => {
  const before = externalIdentityBindingKey(IDENTITY);
  const afterEmailChange = externalIdentityBindingKey({
    issuer: IDENTITY.issuer,
    subject: IDENTITY.subject,
    email: "ada.renamed@example.com",
  });
  assert.deepEqual(before, { issuer: IDENTITY.issuer, subject: IDENTITY.subject });
  assert.deepEqual(afterEmailChange, before);
  assert.equal(
    externalIdentitiesShareBinding(IDENTITY, {
      issuer: IDENTITY.issuer,
      subject: IDENTITY.subject,
      email: "other@example.com",
    }),
    true,
  );
  assert.equal(
    externalIdentitiesShareBinding(IDENTITY, {
      issuer: IDENTITY.issuer,
      subject: "different-subject",
      email: IDENTITY.email,
    }),
    false,
  );
  assert.throws(
    () => externalIdentityBindingKey({ issuer: "", subject: "x", email: "a@b.c" }),
    (error: ExternalSignInError) => error.code === "EXTERNAL_SIGNIN_IDENTITY_INVALID",
  );
});

test("beginExternalSignIn returns the same intermediate state as email confirm", async () => {
  const harness = await setupAuth({ twoFactor: false });
  const start = await harness.authService.startEmailLogin({
    email: USER_EMAIL,
    requestIp: "203.0.113.10",
  });
  const confirm = await harness.authService.confirmEmailCode({
    challengeId: start.challengeId,
    code: "123456",
    requestIp: "203.0.113.10",
  });

  const external = await harness.authService.beginExternalSignIn({
    userId: USER_ID,
    identity: IDENTITY,
    requestIp: "203.0.113.11",
  });

  assert.equal(confirm.userExists, true);
  assert.equal(confirm.nextStep, "device_check");
  assert.equal(external.userExists, true);
  assert.equal(external.nextStep, confirm.nextStep);
  assert.equal(typeof external.authStateId, "string");
  assert.equal("accessToken" in external, false);
  assert.equal("access_token" in external, false);

  harness.setTwoFactor(true);
  const confirm2faStart = await harness.authService.startEmailLogin({
    email: USER_EMAIL,
    requestIp: "203.0.113.12",
  });
  const confirm2fa = await harness.authService.confirmEmailCode({
    challengeId: confirm2faStart.challengeId,
    code: "123456",
    requestIp: "203.0.113.12",
  });
  const external2fa = await harness.authService.beginExternalSignIn({
    userId: USER_ID,
    identity: IDENTITY,
  });
  assert.equal(confirm2fa.nextStep, "two_factor");
  assert.equal(external2fa.nextStep, "two_factor");
});

test("provider cannot obtain a session or bypass 2FA / device check", async () => {
  const harness = await setupAuth({ twoFactor: true });
  const result = await beginExternalSignIn(harness.authService, {
    userId: USER_ID,
    identity: IDENTITY,
  });
  assert.equal(result.nextStep, "two_factor");
  assert.equal("accessToken" in result, false);
  assert.equal("access_token" in result, false);

  const state = await harness.authService.readAuthState(result.authStateId);
  assert.ok(state);
  assert.equal(state.pendingTwoFactor, true);
  assert.equal(state.userId, USER_ID);

  let sessionCreated = 0;
  const twoFactor = new TwoFactorService({
    redis: harness.redis,
    twoFactorRepo: { getEncryptedTotpSecret: async () => null },
    users: { isTwoFactorEnabled: async () => true },
    authService: harness.authService,
    sessionService: {
      createSession: async () => {
        sessionCreated += 1;
        throw new Error("session must not be created");
      },
    },
    config: harness.config,
    emailTemplates: { sendAuthEmailCode: async () => {} },
  } as unknown as ConstructorParameters<typeof TwoFactorService>[0]);

  await assert.rejects(
    () => twoFactor.bootstrapSessionAfterEmail({ authStateId: result.authStateId }),
    (error: { code?: string }) => error.code === "TWO_FACTOR_REQUIRED",
  );
  assert.equal(sessionCreated, 0);

  // Without 2FA, nextStep is device_check — still no Bearer from beginExternalSignIn.
  harness.setTwoFactor(false);
  const deviceCheck = await beginExternalSignIn(harness.authService, {
    userId: USER_ID,
    identity: IDENTITY,
  });
  assert.equal(deviceCheck.nextStep, "device_check");
  assert.equal("access_token" in deviceCheck, false);
  assert.equal("accessToken" in deviceCheck, false);
  const deviceState = await harness.authService.readAuthState(deviceCheck.authStateId);
  assert.ok(deviceState);
  assert.equal(deviceState.pendingTwoFactor, undefined);
  // Intermediate state only — device approval / bootstrap remains a separate Core step.
  assert.equal(deviceState.userId, USER_ID);
});

test("email display attribute does not select or rebind the Core user", async () => {
  const harness = await setupAuth({ userEmail: "bound@example.com" });
  const otherEmailIdentity: ExternalIdentity = {
    issuer: IDENTITY.issuer,
    subject: IDENTITY.subject,
    email: "attacker@evil.example",
  };
  const result = await harness.authService.beginExternalSignIn({
    userId: USER_ID,
    identity: otherEmailIdentity,
  });
  const state = await harness.authService.readAuthState(result.authStateId);
  assert.ok(state);
  assert.equal(state.userId, USER_ID);
  // Auth state email is the Core account email, not the IdP display attribute.
  assert.equal(state.email, "bound@example.com");
  assert.notEqual(state.email, otherEmailIdentity.email);

  await assert.rejects(
    () =>
      harness.authService.beginExternalSignIn({
        userId: "missing-user",
        identity: IDENTITY,
      }),
    (error: ExternalSignInError) => error.code === "USER_NOT_FOUND",
  );
});

test("plugin context exposes AuthProvider beginExternalSignIn and hasPlanFeature", async () => {
  const harness = await setupAuth();
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: true,
  });
  let captured: ApiEnterprisePluginContext | null = null;
  const plugin: ApiEnterprisePlugin = {
    id: "external-signin-probe",
    register(ctx) {
      captured = ctx;
    },
  };
  const ctx = buildEnterprisePluginContext({
    app: { route() {} } as unknown as ApiEnterprisePluginContext["app"],
    config,
    pluginConfig: buildPluginConfig(config),
    resolveUserId: async () => null,
    resolveUserIdAllowUnboundDevice: async () => null,
    postgres: {
      query: async () => [],
      transaction: async (fn) => fn({ query: async () => [] }),
    } as ApiEnterprisePluginContext["postgres"],
    repositories: {
      workspaces: {
        findById: async () => null,
        hasAccess: async () => false,
        create: async () => {
          throw new Error("unused");
        },
        countOwnedByUser: async () => 0,
        listByOwner: async () => [],
        listAccessibleByUser: async () => [],
      },
    },
    services: {},
    outboundMail: {
      isOutboundMailActive: async () => false,
      sendOutboundEmail: async () => {},
    },
    authService: harness.authService,
  });
  plugin.register(ctx);
  assert.ok(captured);
  assert.equal(typeof captured!.beginExternalSignIn, "function");
  assert.equal(typeof captured!.hasPlanFeature, "function");
  assert.equal(captured!.hasPlanFeature({ planTier: "FREE" }, "sso"), true);
  assert.equal(
    captured!.hasPlanFeature({ planTier: "FREE" }, "sso") ===
      hasPlanFeature("FREE", "sso", {
        deploymentMode: "self_hosted",
        enterpriseModulesActive: true,
      }),
    true,
  );

  const state = await captured!.beginExternalSignIn({
    userId: USER_ID,
    identity: IDENTITY,
  });
  assert.equal(state.nextStep, "device_check");
  assert.equal(state.userExists, true);
  assert.equal("accessToken" in state, false);
});
