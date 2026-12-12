import assert from "node:assert/strict";
import test from "node:test";

import {
  TWO_FACTOR_ENROLLMENT_POLICY_HOOK_TIMEOUT_MS,
  evaluateTwoFactorEnrollmentAllowed,
  type TwoFactorEnrollmentPolicyContext,
} from "../src/plugins/two-factor-enrollment.ts";
import type { ApiEnterprisePlugin } from "../src/plugins/types.ts";
import { TwoFactorService } from "../src/two-factor/service.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const SAMPLE_CTX: TwoFactorEnrollmentPolicyContext = {
  userId: "u1",
};

test("without plugin hooks enrollment is allowed", async () => {
  const allowed = await evaluateTwoFactorEnrollmentAllowed(SAMPLE_CTX, {
    plugins: [{ id: "no-hook", register() {} } as ApiEnterprisePlugin],
  });
  assert.equal(allowed, true);
});

test("plugin returning false disallows enrollment", async () => {
  const allowed = await evaluateTwoFactorEnrollmentAllowed(SAMPLE_CTX, {
    plugins: [
      {
        id: "demo",
        register() {},
        isTwoFactorEnrollmentAllowed: () => false,
      } as ApiEnterprisePlugin,
    ],
  });
  assert.equal(allowed, false);
});

test("plugin returning true keeps enrollment allowed", async () => {
  const allowed = await evaluateTwoFactorEnrollmentAllowed(SAMPLE_CTX, {
    plugins: [
      {
        id: "ok",
        register() {},
        isTwoFactorEnrollmentAllowed: async () => true,
      } as ApiEnterprisePlugin,
    ],
  });
  assert.equal(allowed, true);
});

test("any false among plugins wins (disallow)", async () => {
  const allowed = await evaluateTwoFactorEnrollmentAllowed(SAMPLE_CTX, {
    plugins: [
      {
        id: "allow",
        register() {},
        isTwoFactorEnrollmentAllowed: () => true,
      } as ApiEnterprisePlugin,
      {
        id: "deny",
        register() {},
        isTwoFactorEnrollmentAllowed: () => false,
      } as ApiEnterprisePlugin,
    ],
  });
  assert.equal(allowed, false);
});

test("hook throw / timeout fail open (enrollment stays allowed)", async () => {
  const warnings: Array<{ message: string; meta: Record<string, unknown> }> = [];
  const thrown = await evaluateTwoFactorEnrollmentAllowed(SAMPLE_CTX, {
    plugins: [
      {
        id: "boom",
        register() {},
        isTwoFactorEnrollmentAllowed: () => {
          throw new Error("plugin boom");
        },
      } as ApiEnterprisePlugin,
    ],
    logger: {
      warn(message, meta) {
        warnings.push({ message, meta: (meta ?? {}) as Record<string, unknown> });
      },
    },
  });
  assert.equal(thrown, true);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, "plugin isTwoFactorEnrollmentAllowed failed");

  const timedOut = await evaluateTwoFactorEnrollmentAllowed(SAMPLE_CTX, {
    plugins: [
      {
        id: "slow",
        register() {},
        isTwoFactorEnrollmentAllowed: async () => {
          await new Promise((resolve) => {
            setTimeout(resolve, TWO_FACTOR_ENROLLMENT_POLICY_HOOK_TIMEOUT_MS + 50);
          });
          return false;
        },
      } as ApiEnterprisePlugin,
    ],
    timeoutMs: 20,
    logger: {
      warn() {},
    },
  });
  assert.equal(timedOut, true);
});

test("TwoFactorService.getStatus includes enrollmentAllowed from plugins", async () => {
  const config = createTestApiConfig();
  const baseDeps = {
    redis: {
      setWithTtl: async () => {},
      setIfNotExistsWithTtl: async () => true,
      get: async () => null,
      del: async () => 0,
      incr: async () => 1,
      expire: async () => true,
      ttl: async () => -1,
    },
    twoFactorRepo: {
      getEncryptedTotpSecret: async () => null,
      countUnusedBackupCodes: async () => 0,
      getLatestBackupCodesCreatedAt: async () => null,
      getBackupCodesExportedAt: async () => null,
    },
    users: {
      findById: async () => null,
      isTwoFactorEnabled: async () => false,
      setTwoFactorEnabled: async () => {},
    },
    authService: {
      readAuthState: async () => null,
      removeAuthState: async () => {},
    },
    sessionService: {
      createSession: async () => {
        throw new Error("unused");
      },
    },
    config,
  } as unknown as ConstructorParameters<typeof TwoFactorService>[0];

  const defaultService = new TwoFactorService(baseDeps);
  assert.deepEqual(await defaultService.getStatus("u1"), {
    enabled: false,
    backupCodesRemaining: 0,
    backupCodesGeneratedAt: null,
    backupCodesExportedAt: null,
    enrollmentAllowed: true,
  });

  const deniedService = new TwoFactorService({
    ...baseDeps,
    enrollmentPolicyPlugins: [
      {
        id: "demo",
        isTwoFactorEnrollmentAllowed: () => false,
      },
    ],
  });
  assert.deepEqual(await deniedService.getStatus("u1"), {
    enabled: false,
    backupCodesRemaining: 0,
    backupCodesGeneratedAt: null,
    backupCodesExportedAt: null,
    enrollmentAllowed: false,
  });
});
