/**
 * Password monitoring card settings: Core service, repository, and route handlers.
 * Monitoring is a Core feature available on FREE without optional modules or a license.
 */
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { test } from "node:test";

import {
  DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS,
  workspaceMonitoringCardSettingsToDto,
} from "@okkey/types";

import { MonitoringCardSettingsRepository } from "../src/monitoring/repository.ts";
import {
  createMonitoringCardSettingsGetRoute,
  createMonitoringCardSettingsUpdateRoute,
} from "../src/monitoring/routes.ts";
import { MonitoringService, MonitoringServiceError } from "../src/monitoring/service.ts";
import type { PlanEntitlementRuntimeConfig } from "../src/plan-entitlements.ts";
import { entitlementConfig } from "./entitlement-config.ts";

const workspaceId = "1000000000000000100";
const ownerId = "1000000000000000001";
const memberId = "1000000000000000008";

function workspace(planTier: string, overrides?: { custom?: boolean; monitoring?: boolean }) {
  return {
    id: workspaceId,
    name: "Workspace",
    ownerId,
    planTier,
    planCustomOverride: Boolean(overrides?.custom),
    planFeatureOverrides:
      overrides?.monitoring === undefined ? {} : { monitoring: overrides.monitoring },
    createdAt: "",
    updatedAt: "",
  };
}

function memoryDb(options?: { stored?: unknown; memberPermissions?: unknown }) {
  let stored: unknown = options?.stored ?? null;
  const writes: unknown[] = [];

  const query = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
    if (sql.includes("SELECT monitoring_card_settings FROM workspaces")) {
      return [{ monitoring_card_settings: stored }] as T[];
    }
    if (sql.includes("UPDATE workspaces") && sql.includes("monitoring_card_settings")) {
      stored = JSON.parse(String(params[1]));
      writes.push(stored);
      return [];
    }
    if (sql.includes("SELECT owner_id FROM workspaces")) {
      return [{ owner_id: ownerId }] as T[];
    }
    if (sql.includes("FROM workspace_members")) {
      return options?.memberPermissions === undefined
        ? []
        : ([{ permissions_json: options.memberPermissions }] as T[]);
    }
    return [];
  };

  return {
    query,
    writes,
    get stored() {
      return stored;
    },
  };
}

function serviceFor(
  planTier: string,
  config: PlanEntitlementRuntimeConfig = entitlementConfig(),
  db = memoryDb(),
  overrides?: { custom?: boolean; monitoring?: boolean; hasAccess?: boolean },
) {
  return {
    db,
    service: new MonitoringService({
      repository: new MonitoringCardSettingsRepository(db),
      workspaces: {
        findById: async () => workspace(planTier, overrides),
        hasAccess: async () => overrides?.hasAccess !== false,
      } as never,
      db,
      config,
    }),
  };
}

test("SaaS FREE reads and changes card settings", async () => {
  const { service, db } = serviceFor("FREE");
  const initial = await service.getCardSettings(workspaceId, ownerId);
  assert.deepEqual(initial, DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS);

  const updated = await service.updateCardSettings(workspaceId, ownerId, {
    enabled_cards: { compromised: false },
  });
  assert.equal(updated.compromised, false);
  assert.equal(updated.overall, true);
  assert.equal(db.writes.length, 1);

  const readBack = await service.getCardSettings(workspaceId, ownerId);
  assert.equal(readBack.compromised, false);
  assert.equal(readBack.weak, true);
});

test("self-hosted FREE without modules or a license changes card settings", async () => {
  const { service, db } = serviceFor(
    "FREE",
    entitlementConfig({ deploymentMode: "self_hosted", enterpriseModulesEnabled: false }),
  );
  const updated = await service.updateCardSettings(workspaceId, ownerId, {
    enabled_cards: { stale: false },
  });
  assert.equal(updated.stale, false);
  assert.equal(db.writes.length, 1);
});

test("a license lapse does not soft-lock monitoring writes", async () => {
  for (const config of [
    entitlementConfig({
      deploymentMode: "self_hosted",
      enterpriseModulesEnabled: true,
      enterpriseLicenseLapsed: true,
    }),
    entitlementConfig({ enterpriseLicenseLapsed: true }),
  ]) {
    const { service, db } = serviceFor("PREMIUM", config);
    const updated = await service.updateCardSettings(workspaceId, ownerId, {
      enabled_cards: { weak: false },
    });
    assert.equal(updated.weak, false);
    assert.equal(db.writes.length, 1);
  }
});

test("a custom plan override can still turn monitoring writes off", async () => {
  const { service, db } = serviceFor("FREE", entitlementConfig(), memoryDb(), {
    custom: true,
    monitoring: false,
  });
  const readable = await service.getCardSettings(workspaceId, ownerId);
  assert.equal(readable.overall, true);
  await assert.rejects(
    () => service.updateCardSettings(workspaceId, ownerId, { enabled_cards: { weak: false } }),
    (error: unknown) =>
      error instanceof MonitoringServiceError &&
      error.code === "PLAN_FEATURE_REQUIRED" &&
      error.statusCode === 403,
  );
  assert.equal(db.writes.length, 0);
});

test("stored column value is merged over defaults and written back as the wire object", async () => {
  const db = memoryDb({ stored: { enabled_cards: { stale: false, passkeyGap: false } } });
  const repo = new MonitoringCardSettingsRepository(db);
  const read = await repo.read(workspaceId);
  assert.equal(read.stale, false);
  assert.equal(read.passkeyGap, false);
  assert.equal(read.overall, true);

  await repo.write(workspaceId, { ...DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS, reused: false });
  assert.deepEqual(
    db.stored,
    workspaceMonitoringCardSettingsToDto({ ...DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS, reused: false }),
  );
});

test("malformed stored values read as defaults", async () => {
  for (const stored of ["not json", "[1,2]", 42, ["x"], { enabled_cards: "nope" }]) {
    const repo = new MonitoringCardSettingsRepository(memoryDb({ stored }));
    assert.deepEqual(await repo.read(workspaceId), DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS);
  }
  const repo = new MonitoringCardSettingsRepository(
    memoryDb({ stored: JSON.stringify({ enabled_cards: { weak: false } }) }),
  );
  assert.equal((await repo.read(workspaceId)).weak, false);
});

test("non-member and member without settings.put cannot change cards", async () => {
  const outsider = serviceFor("FREE", entitlementConfig(), memoryDb(), { hasAccess: false });
  await assert.rejects(
    () => outsider.service.getCardSettings(workspaceId, memberId),
    (error: unknown) => error instanceof MonitoringServiceError && error.code === "ACCESS_DENIED",
  );

  const member = serviceFor("FREE");
  const settings = await member.service.getCardSettings(workspaceId, memberId);
  assert.equal(settings.overall, true);
  await assert.rejects(
    () => member.service.updateCardSettings(workspaceId, memberId, { enabled_cards: { weak: false } }),
    (error: unknown) =>
      error instanceof MonitoringServiceError &&
      error.code === "ACCESS_DENIED" &&
      error.statusCode === 403,
  );
  assert.equal(member.db.writes.length, 0);
});

test("missing workspace is 404", async () => {
  const db = memoryDb();
  const service = new MonitoringService({
    repository: new MonitoringCardSettingsRepository(db),
    workspaces: { findById: async () => null, hasAccess: async () => false } as never,
    db,
    config: entitlementConfig(),
  });
  await assert.rejects(
    () => service.getCardSettings(workspaceId, ownerId),
    (error: unknown) =>
      error instanceof MonitoringServiceError &&
      error.code === "WORKSPACE_NOT_FOUND" &&
      error.statusCode === 404,
  );
});

test("invalid card-settings payload is rejected", async () => {
  const { service, db } = serviceFor("FREE");
  for (const body of [null, [], "x", 1]) {
    await assert.rejects(
      () => service.updateCardSettings(workspaceId, ownerId, body),
      (error: unknown) =>
        error instanceof MonitoringServiceError &&
        error.code === "INVALID_MONITORING_CARD_SETTINGS" &&
        error.statusCode === 400,
    );
  }
  assert.equal(db.writes.length, 0);
});

function fakeResponse() {
  return {
    statusCode: 0,
    writableEnded: false,
    body: undefined as unknown,
    setHeader() {},
    end(payload?: string) {
      this.writableEnded = true;
      this.body = payload ? JSON.parse(payload) : undefined;
    },
  };
}

test("GET and PATCH handlers keep the enabled_cards response shape on FREE", async () => {
  const { service } = serviceFor("FREE");
  const getRoute = createMonitoringCardSettingsGetRoute(service, async () => ownerId);
  const updateRoute = createMonitoringCardSettingsUpdateRoute(service, async () => ownerId);

  const getRes = fakeResponse();
  await getRoute({
    requestId: "req-get",
    req: {} as IncomingMessage,
    res: getRes as unknown as ServerResponse,
    params: { workspaceId },
  });
  assert.equal(getRes.statusCode, 200);
  assert.deepEqual(getRes.body, workspaceMonitoringCardSettingsToDto(DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS));

  const patchRes = fakeResponse();
  await updateRoute({
    requestId: "req-patch",
    req: { body: { enabled_cards: { compromised: false } } } as unknown as IncomingMessage,
    res: patchRes as unknown as ServerResponse,
    params: { workspaceId },
  });
  assert.equal(patchRes.statusCode, 200);
  const body = patchRes.body as { enabled_cards: { compromised: boolean; overall: boolean } };
  assert.equal(body.enabled_cards.compromised, false);
  assert.equal(body.enabled_cards.overall, true);
});

test("handlers reject anonymous callers and an empty workspace id", async () => {
  const { service } = serviceFor("FREE");
  const anonymous = fakeResponse();
  await createMonitoringCardSettingsGetRoute(service, async () => null)({
    requestId: "req-anon",
    req: {} as IncomingMessage,
    res: anonymous as unknown as ServerResponse,
    params: { workspaceId },
  });
  assert.equal(anonymous.statusCode, 401);
  assert.equal((anonymous.body as { error: string }).error, "AUTH_REQUIRED");

  const noWorkspace = fakeResponse();
  await createMonitoringCardSettingsUpdateRoute(service, async () => ownerId)({
    requestId: "req-empty",
    req: { body: {} } as unknown as IncomingMessage,
    res: noWorkspace as unknown as ServerResponse,
    params: { workspaceId: " " },
  });
  assert.equal(noWorkspace.statusCode, 400);
  assert.equal((noWorkspace.body as { error: string }).error, "INVALID_WORKSPACE_ID");
});
