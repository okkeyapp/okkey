import assert from "node:assert/strict";
import test from "node:test";

import {
  AUDIT_EVENT_FORBIDDEN_FIELDS,
  auditEventContainsForbiddenField,
  buildAuditEvent,
  createAuditEventEmitter,
  findForbiddenAuditField,
  type AuditEvent,
  type AuditEventType,
} from "../src/plugins/audit-events.ts";
import type { ApiEnterprisePlugin } from "../src/plugins/types.ts";
import { hasPlanFeature, PLAN_FEATURE_MATRIX, PLAN_FEATURES } from "@okkey/types";

const ALL_EVENT_TYPES: readonly AuditEventType[] = [
  "auth.login",
  "auth.two_factor",
  "device.approved",
  "device.rejected",
  "workspace.member.invited",
  "workspace.member.role_changed",
  "workspace.member.removed",
  "vault.access.granted",
  "vault.access.revoked",
];

function sampleEvent(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return buildAuditEvent({
    type: "auth.login",
    actorId: "1001",
    target: { id: "1001", type: "user" },
    result: "success",
    ip: "203.0.113.10",
    client: "OkkeyTest/1.0",
    timestamp: "2026-05-01T12:00:00.000Z",
    ...overrides,
  });
}

async function flushMicrotasks(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

test("plan feature auditLog: off on FREE/PREMIUM/TEAM, on on ENTERPRISE", () => {
  assert.equal(PLAN_FEATURES.includes("auditLog"), true);
  assert.equal(PLAN_FEATURE_MATRIX.FREE.auditLog, false);
  assert.equal(PLAN_FEATURE_MATRIX.PREMIUM.auditLog, false);
  assert.equal(PLAN_FEATURE_MATRIX.TEAM.auditLog, false);
  assert.equal(PLAN_FEATURE_MATRIX.ENTERPRISE.auditLog, true);
  assert.equal(hasPlanFeature("FREE", "auditLog"), false);
  assert.equal(hasPlanFeature("ENTERPRISE", "auditLog"), true);
  assert.equal(
    hasPlanFeature("FREE", "auditLog", {
      deploymentMode: "self_hosted",
      enterpriseModulesActive: true,
    }),
    true,
  );
  assert.equal(
    hasPlanFeature("ENTERPRISE", "auditLog", {
      deploymentMode: "self_hosted",
      enterpriseModulesActive: false,
    }),
    false,
  );
  // Keep auditLog / sso / scim ENTERPRISE-only matrix consistent.
  assert.equal(PLAN_FEATURE_MATRIX.ENTERPRISE.sso, true);
  assert.equal(PLAN_FEATURE_MATRIX.ENTERPRISE.scim, true);
  assert.equal(PLAN_FEATURE_MATRIX.FREE.sso, false);
  assert.equal(PLAN_FEATURE_MATRIX.FREE.scim, false);
});

test("ApiEnterprisePlugin.onAuditEvent is optional and typed", () => {
  const withoutHook: ApiEnterprisePlugin = {
    id: "core-only",
    register() {},
  };
  const withHook: ApiEnterprisePlugin = {
    id: "audit-plugin",
    register() {},
    onAuditEvent(event) {
      assert.equal(typeof event.type, "string");
      assert.equal(typeof event.timestamp, "string");
      assert.ok(event.result === "success" || event.result === "failure");
    },
  };
  assert.equal(withoutHook.onAuditEvent, undefined);
  assert.equal(typeof withHook.onAuditEvent, "function");
});

test("audit event contract covers every emit type and allowlisted fields only", () => {
  for (const type of ALL_EVENT_TYPES) {
    const event = sampleEvent({ type, result: type === "auth.two_factor" ? "failure" : "success" });
    assert.deepEqual(Object.keys(event).sort(), [
      "actorId",
      "client",
      "ip",
      "result",
      "target",
      "timestamp",
      "type",
    ]);
    assert.equal(findForbiddenAuditField(event), null);
    assert.equal(auditEventContainsForbiddenField(event), false);
  }
});

test("forbidden fields check rejects secret-bearing keys", () => {
  for (const field of AUDIT_EVENT_FORBIDDEN_FIELDS) {
    assert.equal(
      findForbiddenAuditField({ type: "auth.login", [field]: "secret-value" }),
      field,
      field,
    );
  }
  assert.equal(
    findForbiddenAuditField({
      type: "auth.login",
      target: { id: "1", type: "user", password: "nope" },
    }),
    "password",
  );
  const clean = sampleEvent();
  assert.equal(findForbiddenAuditField(clean), null);
});

test("emitter drops events that contain forbidden fields", async () => {
  const received: AuditEvent[] = [];
  const warnings: Array<{ message: string; fields: Record<string, unknown> }> = [];
  const emitter = createAuditEventEmitter({
    plugins: [
      {
        id: "audit",
        onAuditEvent(event) {
          received.push(event);
        },
      },
    ],
    logger: {
      warn(message, fields) {
        warnings.push({ message, fields: (fields ?? {}) as Record<string, unknown> });
      },
    },
  });

  emitter.emit({
    ...sampleEvent(),
    // @ts-expect-error intentional forbidden field for runtime guard
    password: "should-never-ship",
  });
  await flushMicrotasks();
  assert.equal(received.length, 0);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, "audit event dropped: forbidden field");
});

test("without plugin hooks emit is a no-op", async () => {
  const emitter = createAuditEventEmitter({
    plugins: [{ id: "no-hook", register() {} } as ApiEnterprisePlugin],
  });
  emitter.emit(sampleEvent());
  await flushMicrotasks();
});

test("plugin onAuditEvent failure is isolated and does not throw to caller", async () => {
  const received: string[] = [];
  const warnings: Array<{ message: string; fields: Record<string, unknown> }> = [];
  const secret = "smtp-password-should-not-leak";
  const emitter = createAuditEventEmitter({
    plugins: [
      {
        id: "failing",
        async onAuditEvent() {
          received.push("failing-start");
          throw new Error(`boom ${secret}`);
        },
      },
      {
        id: "ok",
        onAuditEvent(event) {
          received.push(`ok:${event.type}`);
        },
      },
    ],
    logger: {
      warn(message, fields) {
        warnings.push({ message, fields: (fields ?? {}) as Record<string, unknown> });
      },
    },
  });

  assert.doesNotThrow(() => emitter.emit(sampleEvent({ type: "device.approved" })));
  await flushMicrotasks(20);
  // Allow the async IIFE to settle.
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.ok(received.includes("failing-start"));
  assert.ok(received.includes("ok:device.approved"));
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, "plugin onAuditEvent failed");
  assert.equal(warnings[0]?.fields.pluginId, "failing");
  assert.equal(warnings[0]?.fields.type, "device.approved");
  assert.equal("cause" in (warnings[0]?.fields ?? {}), false);
  assert.equal(JSON.stringify(warnings).includes(secret), false);
});

test("plugin onAuditEvent timeout does not break the caller", async () => {
  let finished = false;
  const warnings: Array<{ message: string; fields: Record<string, unknown> }> = [];
  const emitter = createAuditEventEmitter({
    timeoutMs: 30,
    plugins: [
      {
        id: "slow",
        async onAuditEvent() {
          await new Promise((resolve) => setTimeout(resolve, 200));
          finished = true;
        },
      },
    ],
    logger: {
      warn(message, fields) {
        warnings.push({ message, fields: (fields ?? {}) as Record<string, unknown> });
      },
    },
  });

  const started = Date.now();
  assert.doesNotThrow(() => emitter.emit(sampleEvent({ type: "auth.login", result: "failure" })));
  assert.ok(Date.now() - started < 50, "emit must return immediately (fire-and-forget)");

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, "plugin onAuditEvent failed");
  assert.equal(warnings[0]?.fields.pluginId, "slow");
  // Hook may still complete later; Core already abandoned waiting.
  assert.equal(typeof finished, "boolean");
});

test("emitter delivers exactly one event per emit call to each hook", async () => {
  const events: AuditEvent[] = [];
  const emitter = createAuditEventEmitter({
    plugins: [
      {
        id: "audit",
        onAuditEvent(event) {
          events.push(event);
        },
      },
    ],
  });

  for (const type of ALL_EVENT_TYPES) {
    emitter.emit(
      sampleEvent({
        type,
        result: type === "auth.two_factor" || type === "auth.login" ? "failure" : "success",
      }),
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(events.length, ALL_EVENT_TYPES.length);
  assert.deepEqual(
    events.map((event) => event.type).sort(),
    [...ALL_EVENT_TYPES].sort(),
  );
  for (const event of events) {
    assert.equal(findForbiddenAuditField(event), null);
  }
});
