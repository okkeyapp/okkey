import test from "node:test";
import assert from "node:assert/strict";
import { MASTER_PASSWORD_POLICY_VERSION } from "@okkey/types";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createApiApp } from "../src/app.ts";
import type { ApiConfig } from "../src/config.ts";
import { createTestApiConfig } from "./test-api-config.ts";
import type { SessionService } from "../src/session/service.ts";
import type { UsersRepository } from "../src/storage/repositories.ts";
import type { VaultService } from "../src/vault/service.ts";

class MockResponse {
  statusCode = 200;
  writableEnded = false;
  body = "";
  private readonly headers = new Map<string, string>();

  setHeader(name: string, value: string): void {
    this.headers.set(name.toLowerCase(), value);
  }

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

const config: ApiConfig = createTestApiConfig();

function createVaultServiceStub(): VaultService {
  return {
    listAccessibleWorkspaces: async () => [],
    listWorkspaceVaults: async () => [],
    getVault: async () => {
      throw new Error("not used");
    },
  } as unknown as VaultService;
}

function createSessionServiceStub(): SessionService {
  return {
    async resolveAccessToken(token: string) {
      if (token.trim() === "test-access-token") {
        return { userId: "u1", deviceId: "d1", scope: null, tokenHash: "hash" };
      }
      return null;
    },
  } as unknown as SessionService;
}

function createUsersRepositoryStub(): Pick<
  UsersRepository,
  "loadAccountProfile" | "updateAccountProfile" | "updateMasterPasswordShares"
> {
  let state = {
    email: "user@example.com",
    firstName: "Ann" as string | null,
    lastName: "Bee" as string | null,
    locale: "en" as string | null,
    billingRegion: "US" as string | null,
    vaultIdleLockSeconds: 900,
    masterPasswordChangedAt: "2026-01-01T00:00:00.000Z",
    productTourCompleted: false,
    productTourStep: 1,
  };
  return {
    async loadAccountProfile(userId: string) {
      if (userId !== "u1") {
        return null;
      }
      return state;
    },
    async updateAccountProfile(userId, patch) {
      if (userId !== "u1") {
        return null;
      }
      state = {
        ...state,
        firstName: Object.prototype.hasOwnProperty.call(patch, "firstName") ? patch.firstName ?? null : state.firstName,
        lastName: Object.prototype.hasOwnProperty.call(patch, "lastName") ? patch.lastName ?? null : state.lastName,
        locale: Object.prototype.hasOwnProperty.call(patch, "locale") ? patch.locale ?? null : state.locale,
        billingRegion: Object.prototype.hasOwnProperty.call(patch, "billingRegion")
          ? patch.billingRegion ?? null
          : state.billingRegion,
        vaultIdleLockSeconds: Object.prototype.hasOwnProperty.call(patch, "vaultIdleLockSeconds")
          ? patch.vaultIdleLockSeconds ?? state.vaultIdleLockSeconds
          : state.vaultIdleLockSeconds,
        productTourCompleted: Object.prototype.hasOwnProperty.call(patch, "productTourCompleted")
          ? Boolean(patch.productTourCompleted)
          : state.productTourCompleted,
        productTourStep: Object.prototype.hasOwnProperty.call(patch, "productTourStep")
          ? Number(patch.productTourStep) || 1
          : state.productTourStep,
      };
      return state;
    },
    async updateMasterPasswordShares(userId) {
      if (userId !== "u1") {
        return null;
      }
      state = {
        ...state,
        masterPasswordChangedAt: "2026-03-02T21:59:00.000Z",
      };
      return state.masterPasswordChangedAt;
    },
  };
}

async function dispatch(input: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  vaultService?: VaultService;
  sessionService?: SessionService;
  deviceService?: { isSessionDeviceTrusted: (userId: string, deviceId: string) => Promise<boolean> };
  usersRepository?: Pick<
    UsersRepository,
    "loadAccountProfile" | "updateAccountProfile" | "updateMasterPasswordShares"
  >;
}) {
  const app = createApiApp(config, loggerStub(), {
    vaultService: input.vaultService ?? createVaultServiceStub(),
    ...(input.sessionService !== undefined ? { sessionService: input.sessionService } : {}),
    ...(input.deviceService !== undefined
      ? { deviceService: input.deviceService as never }
      : {}),
    ...(input.usersRepository !== undefined ? { usersRepository: input.usersRepository } : {}),
  });
  const req = {
    method: input.method,
    url: input.url,
    headers: input.headers ?? {},
    body: input.body,
  } as IncomingMessage;
  const res = new MockResponse();

  await app.handler()(req, res as unknown as ServerResponse);
  return res;
}

test("GET /account/profile without auth returns 401", async () => {
  const res = await dispatch({
    method: "GET",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
  });

  assert.equal(res.statusCode, 401);
});

test("GET /account/profile without usersRepository is not routed (404)", async () => {
  const res = await dispatch({
    method: "GET",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    headers: { authorization: "Bearer test-access-token" },
  });

  assert.equal(res.statusCode, 404);
});

test("GET /account/profile with auth returns profile", async () => {
  const res = await dispatch({
    method: "GET",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    headers: { authorization: "Bearer test-access-token" },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as {
    email: string;
    first_name: string | null;
    last_name: string | null;
    locale: string | null;
    billing_region: string | null;
    vault_idle_lock_seconds: number;
    master_password_changed_at: string;
    product_tour_completed: boolean;
    product_tour_step: number;
  };
  assert.equal(payload.email, "user@example.com");
  assert.equal(payload.first_name, "Ann");
  assert.equal(payload.last_name, "Bee");
  assert.equal(payload.locale, "en");
  assert.equal(payload.billing_region, "US");
  assert.equal(payload.vault_idle_lock_seconds, 900);
  assert.equal(payload.master_password_changed_at, "2026-01-01T00:00:00.000Z");
  assert.equal(payload.product_tour_completed, false);
  assert.equal(payload.product_tour_step, 1);
});

test("GET /account/profile for a pending session returns only the display name", async () => {
  const res = await dispatch({
    method: "GET",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    deviceService: {
      isSessionDeviceTrusted: async () => false,
    },
    headers: { authorization: "Bearer test-access-token" },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as Record<string, unknown>;
  assert.equal(payload.first_name, "Ann");
  assert.equal(payload.last_name, "Bee");
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "email"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "locale"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "billing_region"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "vault_idle_lock_seconds"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "master_password_changed_at"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "product_tour_completed"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "product_tour_step"), false);
  assert.deepEqual(Object.keys(payload).sort(), ["first_name", "last_name"]);
});

test("GET /account/profile for an unbound session returns only the display name", async () => {
  const res = await dispatch({
    method: "GET",
    url: "/account/profile",
    sessionService: {
      async resolveAccessToken(token: string) {
        if (token.trim() === "tok-unbound") {
          return { userId: "u1", deviceId: null, scope: null, tokenHash: "hash:unbound" };
        }
        return null;
      },
    } as unknown as SessionService,
    usersRepository: createUsersRepositoryStub(),
    deviceService: {
      isSessionDeviceTrusted: async () => false,
    },
    headers: { authorization: "Bearer tok-unbound" },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as {
    first_name: string | null;
    last_name: string | null;
    email?: string;
  };
  assert.equal(payload.first_name, "Ann");
  assert.equal(payload.last_name, "Bee");
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "email"), false);
  assert.deepEqual(Object.keys(payload).sort(), ["first_name", "last_name"]);
});

test("GET /account/profile for a trusted bound session returns the full profile", async () => {
  const res = await dispatch({
    method: "GET",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    deviceService: {
      isSessionDeviceTrusted: async () => true,
    },
    headers: { authorization: "Bearer test-access-token" },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as {
    email: string;
    first_name: string | null;
    last_name: string | null;
    locale: string | null;
  };
  assert.equal(payload.email, "user@example.com");
  assert.equal(payload.first_name, "Ann");
  assert.equal(payload.last_name, "Bee");
  assert.equal(payload.locale, "en");
});

test("PATCH /account/profile requires a trusted device", async () => {
  const res = await dispatch({
    method: "PATCH",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    deviceService: {
      isSessionDeviceTrusted: async () => false,
    },
    headers: { authorization: "Bearer test-access-token" },
    body: { first_name: "Nope" },
  });

  assert.equal(res.statusCode, 401);
});

test("PATCH /account/profile updates display preferences", async () => {
  const res = await dispatch({
    method: "PATCH",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    headers: { authorization: "Bearer test-access-token" },
    body: {
      first_name: " Sasha ",
      last_name: "",
      locale: "ru",
      billing_region: "de",
    },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as {
    first_name: string | null;
    last_name: string | null;
    locale: string | null;
    billing_region: string | null;
  };
  assert.equal(payload.first_name, "Sasha");
  assert.equal(payload.last_name, null);
  assert.equal(payload.locale, "ru");
  assert.equal(payload.billing_region, "DE");
});

test("PATCH /account/profile updates vault_idle_lock_seconds", async () => {
  const res = await dispatch({
    method: "PATCH",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    headers: { authorization: "Bearer test-access-token" },
    body: { vault_idle_lock_seconds: 1800 },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { vault_idle_lock_seconds: number };
  assert.equal(payload.vault_idle_lock_seconds, 1800);
});

test("POST /account/master-password/change updates shares", async () => {
  const share = Buffer.alloc(32, 7).toString("base64");
  const salt = Buffer.alloc(16, 9).toString("base64");
  const res = await dispatch({
    method: "POST",
    url: "/account/master-password/change",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    headers: { authorization: "Bearer test-access-token" },
    body: {
      server_key_share: share,
      password_kdf_salt: salt,
      password_kdf_params_version: 1,
      master_password_policy_version: MASTER_PASSWORD_POLICY_VERSION,
    },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { master_password_changed_at: string };
  assert.equal(payload.master_password_changed_at, "2026-03-02T21:59:00.000Z");
});

test("POST /account/master-password/change rejects a missing policy version", async () => {
  let updates = 0;
  const users = createUsersRepositoryStub();
  const original = users.updateMasterPasswordShares.bind(users);
  users.updateMasterPasswordShares = async (...args) => {
    updates += 1;
    return original(...args);
  };
  const share = Buffer.alloc(32, 7).toString("base64");
  const salt = Buffer.alloc(16, 9).toString("base64");
  const res = await dispatch({
    method: "POST",
    url: "/account/master-password/change",
    sessionService: createSessionServiceStub(),
    usersRepository: users,
    headers: { authorization: "Bearer test-access-token" },
    body: {
      server_key_share: share,
      password_kdf_salt: salt,
      password_kdf_params_version: 1,
    },
  });

  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "MASTER_PASSWORD_POLICY_REJECTED");
  assert.equal(updates, 0);
});

test("PATCH /account/profile rejects invalid payload", async () => {
  const res = await dispatch({
    method: "PATCH",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    headers: { authorization: "Bearer test-access-token" },
    body: {
      locale: "zz",
      billing_region: "USA",
    },
  });

  assert.equal(res.statusCode, 400);
});

test("PATCH /account/profile updates product tour progress", async () => {
  const res = await dispatch({
    method: "PATCH",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    headers: { authorization: "Bearer test-access-token" },
    body: {
      product_tour_step: 4,
      product_tour_completed: false,
    },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as {
    product_tour_completed: boolean;
    product_tour_step: number;
  };
  assert.equal(payload.product_tour_completed, false);
  assert.equal(payload.product_tour_step, 4);
});

test("PATCH /account/profile can complete the product tour", async () => {
  const res = await dispatch({
    method: "PATCH",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    headers: { authorization: "Bearer test-access-token" },
    body: {
      product_tour_completed: true,
      product_tour_step: 4,
    },
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as {
    product_tour_completed: boolean;
    product_tour_step: number;
  };
  assert.equal(payload.product_tour_completed, true);
  assert.equal(payload.product_tour_step, 4);
});

test("PATCH /account/profile rejects invalid product tour step", async () => {
  const res = await dispatch({
    method: "PATCH",
    url: "/account/profile",
    sessionService: createSessionServiceStub(),
    usersRepository: createUsersRepositoryStub(),
    headers: { authorization: "Bearer test-access-token" },
    body: { product_tour_step: 9 },
  });

  assert.equal(res.statusCode, 400);
});
