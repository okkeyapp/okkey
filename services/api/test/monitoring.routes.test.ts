/**
 * Password monitoring card-settings routes are Core routes: mounted without
 * optional modules and usable on FREE (SaaS and self-hosted).
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

import { createApiApp } from "../src/app.ts";
import type { ApiConfig } from "../src/config.ts";
import { MonitoringCardSettingsRepository } from "../src/monitoring/repository.ts";
import { MonitoringService } from "../src/monitoring/service.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const WORKSPACE_ID = "1000000000000000100";
const OWNER_ID = "1000000000000000001";

class MockResponse {
  statusCode = 200;
  writableEnded = false;
  body = "";

  setHeader(_name: string, _value: string): void {}

  end(chunk?: string): void {
    if (chunk) {
      this.body += chunk;
    }
    this.writableEnded = true;
  }
}

function loggerStub() {
  return {
    info(_message: string, _extra?: Record<string, unknown>) {},
    warn(_message: string, _extra?: Record<string, unknown>) {},
    error(_message: string, _extra?: Record<string, unknown>) {},
  };
}

function freeWorkspaceApp(config: ApiConfig) {
  let stored: unknown = null;
  const db = {
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (sql.includes("SELECT monitoring_card_settings FROM workspaces")) {
        return [{ monitoring_card_settings: stored }] as T[];
      }
      if (sql.includes("UPDATE workspaces") && sql.includes("monitoring_card_settings")) {
        stored = JSON.parse(String(params[1]));
        return [];
      }
      if (sql.includes("SELECT owner_id FROM workspaces")) {
        return [{ owner_id: OWNER_ID }] as T[];
      }
      return [];
    },
  };
  const monitoringService = new MonitoringService({
    repository: new MonitoringCardSettingsRepository(db),
    workspaces: {
      findById: async () => ({
        id: WORKSPACE_ID,
        name: "Workspace",
        ownerId: OWNER_ID,
        planTier: "FREE",
        planCustomOverride: false,
        planFeatureOverrides: {},
      }),
      hasAccess: async () => true,
    } as never,
    db,
    config,
  });
  return createApiApp(config, loggerStub(), { monitoringService }, { enterprisePlugins: [] });
}

async function dispatch(
  app: ReturnType<typeof createApiApp>,
  method: string,
  url: string,
  body?: unknown,
) {
  const req = {
    method,
    url,
    headers: { "x-user-id": OWNER_ID, "content-type": "application/json" },
    body: body ?? {},
  } as IncomingMessage;
  const res = new MockResponse();
  await app.handler()(req, res as unknown as ServerResponse);
  return res;
}

const DEPLOYMENTS: ReadonlyArray<readonly [string, ApiConfig]> = [
  [
    "self-hosted without modules",
    createTestApiConfig({
      deploymentMode: "self_hosted",
      enterpriseModulesEnabled: false,
      enterpriseModulesRequested: false,
    }),
  ],
  ["SaaS", createTestApiConfig({ deploymentMode: "saas" })],
];

for (const [label, config] of DEPLOYMENTS) {
  test(`${label}: FREE workspace reads and updates monitoring card settings`, async () => {
    const app = freeWorkspaceApp(config);
    const path = `/workspaces/${WORKSPACE_ID}/monitoring/card-settings`;

    const initial = await dispatch(app, "GET", path);
    assert.equal(initial.statusCode, 200, initial.body);
    const initialBody = JSON.parse(initial.body) as { enabled_cards: Record<string, boolean> };
    assert.equal(initialBody.enabled_cards.overall, true);
    assert.equal(initialBody.enabled_cards.twoFactorGap, true);

    const patched = await dispatch(app, "PATCH", path, { enabled_cards: { weak: false } });
    assert.equal(patched.statusCode, 200, patched.body);
    assert.equal(
      (JSON.parse(patched.body) as { enabled_cards: Record<string, boolean> }).enabled_cards.weak,
      false,
    );

    const put = await dispatch(app, "PUT", path, { enabled_cards: { stale: false } });
    assert.equal(put.statusCode, 200, put.body);

    const readBack = await dispatch(app, "GET", path);
    const readBody = JSON.parse(readBack.body) as { enabled_cards: Record<string, boolean> };
    assert.equal(readBody.enabled_cards.stale, false);
    assert.equal(readBody.enabled_cards.weak, true);
  });
}

test("monitoring card settings require auth", async () => {
  const app = freeWorkspaceApp(createTestApiConfig());
  const req = {
    method: "GET",
    url: `/workspaces/${WORKSPACE_ID}/monitoring/card-settings`,
    headers: { "content-type": "application/json" },
    body: {},
  } as IncomingMessage;
  const res = new MockResponse();
  await app.handler()(req, res as unknown as ServerResponse);
  assert.equal(res.statusCode, 401);
});

test("only card-settings monitoring paths are mounted", async () => {
  const app = freeWorkspaceApp(createTestApiConfig());
  for (const [method, url] of [
    ["GET", "/monitoring"],
    ["POST", "/monitoring"],
    ["GET", `/workspaces/${WORKSPACE_ID}/monitoring`],
    ["PATCH", `/workspaces/${WORKSPACE_ID}/monitoring`],
    ["POST", `/workspaces/${WORKSPACE_ID}/monitoring/card-settings`],
    ["POST", `/workspaces/${WORKSPACE_ID}/monitoring/hibp`],
  ] as const) {
    const res = await dispatch(app, method, url);
    assert.equal(res.statusCode, 404, `${method} ${url}`);
  }
});
