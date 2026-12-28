/**
 * updateVaultAccess: workspace membership is verified before recipient keys are
 * read, and every non-revoke change of a request is applied atomically.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  WorkspaceSharedVaultsService,
  WorkspaceSharedVaultsServiceError,
} from "../src/workspace-shared-vaults/service.ts";
import { entitlementConfig } from "./entitlement-config.ts";

const actorId = "1000000000000000001";
const memberId = "1000000000000000002";
const outsiderId = "1000000000000000006";
const unknownId = "1000000000000000007";
const profileId = "1000000000000000003";
const workspaceId = "1000000000000000004";
const vaultId = "1000000000000000005";

const VALID_PK = Buffer.alloc(32, 1).toString("base64");
const VALID_PQ = Buffer.alloc(1184, 2).toString("base64");

const NOT_IN_WORKSPACE = {
  code: "BAD_REQUEST",
  statusCode: 400,
  message: "member is not in workspace",
};

function hybridWrap(recipientUserId: string) {
  return {
    crypto_version: 2,
    algorithm: "opaque",
    payload: "Yg==",
    meta: {
      entity: "vault_key_wrap",
      key_wrap_scheme: "hybrid_ecc_pq_v1",
      recipient_user_id: recipientUserId,
    },
  };
}

type Params = unknown[] | undefined;

interface State {
  vaultMembers: Map<string, string>;
  vaultKeys: Map<string, Buffer>;
  vaultProfiles: Map<string, string>;
}

interface Executor {
  query(sql: string, params?: Params): Promise<unknown[]>;
}

/**
 * In-memory database: the pool executor only serves permission reads; every
 * membership check, key read and write must go through the transaction
 * executor. A transaction restores the snapshot when its callback throws.
 */
function createFakeDb() {
  const state: State = {
    vaultMembers: new Map(),
    vaultKeys: new Map(),
    vaultProfiles: new Map(),
  };
  const workspaceMembers = new Set<string>([memberId]);
  const usersWithKeys = new Set<string>([actorId, memberId, outsiderId]);
  const txLog: string[] = [];
  let commits = 0;

  function handle(sql: string, params: Params, inTx: boolean): unknown[] {
    if (sql.includes("SELECT owner_id FROM workspaces")) {
      return [{ owner_id: actorId }];
    }
    if (!inTx) {
      if (
        sql.includes("SELECT EXISTS") ||
        sql.includes("public_pq_key") ||
        sql.includes("INSERT INTO")
      ) {
        throw new Error(`pool executor must not run: ${sql.trim().slice(0, 40)}`);
      }
      return [];
    }
    if (sql.includes("SELECT EXISTS")) {
      const userId = String(params?.[1]);
      txLog.push(`membership:${userId}`);
      return [{ ok: userId === actorId || workspaceMembers.has(userId) }];
    }
    if (sql.includes("public_pq_key")) {
      const userId = String(params?.[0]);
      txLog.push(`keys:${userId}`);
      return usersWithKeys.has(userId) ? [{ public_key: VALID_PK, public_pq_key: VALID_PQ }] : [];
    }
    if (sql.includes("FROM profiles")) {
      return [{ id: profileId, builtin_key: "extended" }];
    }
    if (sql.includes("INSERT INTO vault_members")) {
      state.vaultMembers.set(String(params?.[2]), String(params?.[3]));
      return [];
    }
    if (sql.includes("INSERT INTO vault_keys")) {
      state.vaultKeys.set(String(params?.[2]), params?.[3] as Buffer);
      return [];
    }
    if (sql.includes("INSERT INTO vault_profiles")) {
      state.vaultProfiles.set(String(params?.[2]), String(params?.[3]));
      return [];
    }
    return [];
  }

  const pool: Executor = {
    query: async (sql, params) => handle(sql, params, false),
  };
  const tx: Executor = {
    query: async (sql, params) => handle(sql, params, true),
  };

  const db = {
    query: pool.query,
    async transaction<T>(fn: (executor: Executor) => Promise<T>): Promise<T> {
      const snapshot: State = {
        vaultMembers: new Map(state.vaultMembers),
        vaultKeys: new Map(state.vaultKeys),
        vaultProfiles: new Map(state.vaultProfiles),
      };
      try {
        const result = await fn(tx);
        commits += 1;
        return result;
      } catch (error) {
        state.vaultMembers = snapshot.vaultMembers;
        state.vaultKeys = snapshot.vaultKeys;
        state.vaultProfiles = snapshot.vaultProfiles;
        throw error;
      }
    },
  };

  return { db, state, txLog, commits: () => commits };
}

function createService(opts?: { onRevoke?: (state: State) => void }) {
  const fake = createFakeDb();
  const service = new WorkspaceSharedVaultsService({
    vaults: {
      findById: async () => ({
        id: vaultId,
        workspaceId,
        name: "Shared",
        description: "",
        icon: "",
        isPersonal: false,
        ownerId: actorId,
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      listAccessibleByWorkspace: async () => [],
      listByWorkspace: async () => [],
      canReadVault: async () => true,
      canManageVaultSettings: async () => true,
      create: async () => {
        throw new Error("not used");
      },
      updateMetadata: async () => null,
      deleteById: async () => false,
    },
    workspaces: {
      findById: async () => ({
        id: workspaceId,
        name: "WS",
        ownerId: actorId,
        planTier: "TEAM",
        createdAt: "",
        updatedAt: "",
      }),
      hasAccess: async () => true,
      listAccessibleByUser: async () => [],
    },
    db: fake.db as never,
    vaultSharing: {
      shareVault: async () => {},
      revokeVaultAccess: async () => {
        opts?.onRevoke?.(fake.state);
      },
    },
    config: entitlementConfig(),
  });
  return { service, ...fake };
}

function grant(userId: string) {
  return { userId, profileId, encryptedVaultKey: hybridWrap(userId) };
}

async function expectNotInWorkspace(run: () => Promise<unknown>): Promise<void> {
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof WorkspaceSharedVaultsServiceError);
    assert.equal(error.code, NOT_IN_WORKSPACE.code);
    assert.equal(error.statusCode, NOT_IN_WORKSPACE.statusCode);
    assert.equal(error.message, NOT_IN_WORKSPACE.message);
    return true;
  });
}

function emptyState(state: State): void {
  assert.equal(state.vaultMembers.size, 0);
  assert.equal(state.vaultKeys.size, 0);
  assert.equal(state.vaultProfiles.size, 0);
}

test("updateVaultAccess rejects a grant for a user from another workspace", async () => {
  const { service, state } = createService();
  await expectNotInWorkspace(() =>
    service.updateVaultAccess(vaultId, actorId, {
      grants: [grant(outsiderId)],
      profileUpdates: [],
      revokes: [],
      baseVersion: 0,
    }),
  );
  emptyState(state);
});

test("updateVaultAccess rejects a profile update for a user from another workspace", async () => {
  const { service, state } = createService();
  await expectNotInWorkspace(() =>
    service.updateVaultAccess(vaultId, actorId, {
      grants: [],
      profileUpdates: [{ userId: outsiderId, profileId }],
      revokes: [],
      baseVersion: 0,
    }),
  );
  emptyState(state);
});

test("updateVaultAccess returns the same error for unknown and foreign users in grants", async () => {
  const errors: WorkspaceSharedVaultsServiceError[] = [];
  for (const userId of [unknownId, outsiderId]) {
    const { service, txLog } = createService();
    await assert.rejects(
      () =>
        service.updateVaultAccess(vaultId, actorId, {
          grants: [grant(userId)],
          profileUpdates: [],
          revokes: [],
          baseVersion: 0,
        }),
      (error: unknown) => {
        assert.ok(error instanceof WorkspaceSharedVaultsServiceError);
        errors.push(error);
        return true;
      },
    );
    // Membership is checked first and no recipient keys are read afterwards.
    assert.deepEqual(txLog, [`membership:${userId}`]);
  }
  assert.equal(errors.length, 2);
  assert.equal(errors[0]!.code, errors[1]!.code);
  assert.equal(errors[0]!.statusCode, errors[1]!.statusCode);
  assert.equal(errors[0]!.message, errors[1]!.message);
  assert.equal(errors[0]!.message, NOT_IN_WORKSPACE.message);
  assert.equal(errors[0]!.code, NOT_IN_WORKSPACE.code);
  assert.equal(errors[0]!.statusCode, NOT_IN_WORKSPACE.statusCode);
});

test("updateVaultAccess returns the same error for unknown and foreign users in profileUpdates", async () => {
  const errors: WorkspaceSharedVaultsServiceError[] = [];
  for (const userId of [unknownId, outsiderId]) {
    const { service } = createService();
    await assert.rejects(
      () =>
        service.updateVaultAccess(vaultId, actorId, {
          grants: [],
          profileUpdates: [{ userId, profileId }],
          revokes: [],
          baseVersion: 0,
        }),
      (error: unknown) => {
        assert.ok(error instanceof WorkspaceSharedVaultsServiceError);
        errors.push(error);
        return true;
      },
    );
  }
  assert.equal(errors.length, 2);
  assert.equal(errors[0]!.code, errors[1]!.code);
  assert.equal(errors[0]!.statusCode, errors[1]!.statusCode);
  assert.equal(errors[0]!.message, errors[1]!.message);
  assert.equal(errors[0]!.message, NOT_IN_WORKSPACE.message);
});

test("updateVaultAccess checks membership of every target before reading any keys", async () => {
  const { service, txLog } = createService();
  await expectNotInWorkspace(() =>
    service.updateVaultAccess(vaultId, actorId, {
      grants: [grant(memberId), grant(outsiderId)],
      profileUpdates: [],
      revokes: [],
      baseVersion: 0,
    }),
  );
  assert.deepEqual(txLog, [`membership:${memberId}`, `membership:${outsiderId}`]);
});

test("updateVaultAccess trims user ids consistently", async () => {
  const { service, state } = createService();
  await service.updateVaultAccess(vaultId, actorId, {
    grants: [{ ...grant(memberId), userId: ` ${memberId} ` }],
    profileUpdates: [{ userId: ` ${actorId} `, profileId }],
    revokes: [],
    baseVersion: 0,
  });
  assert.ok(state.vaultMembers.has(memberId));
  assert.ok(state.vaultProfiles.has(actorId));
});

test("updateVaultAccess rolls back earlier grants when a later grant fails", async () => {
  const { service, state } = createService();
  await expectNotInWorkspace(() =>
    service.updateVaultAccess(vaultId, actorId, {
      grants: [grant(memberId), grant(outsiderId)],
      profileUpdates: [],
      revokes: [],
      baseVersion: 0,
    }),
  );
  emptyState(state);
});

test("updateVaultAccess rolls back already written changes when a later write fails", async () => {
  const { service, state } = createService();
  await assert.rejects(
    () =>
      service.updateVaultAccess(vaultId, actorId, {
        grants: [grant(actorId), { ...grant(memberId), profileId: "not-an-entity-id" }],
        profileUpdates: [{ userId: memberId, profileId }],
        revokes: [],
        baseVersion: 0,
      }),
    (error: unknown) => {
      assert.ok(error instanceof WorkspaceSharedVaultsServiceError);
      assert.equal(error.code, "BAD_REQUEST");
      assert.equal(error.message, "userId and profileId must be entity ids");
      return true;
    },
  );
  emptyState(state);
});

test("updateVaultAccess rolls back a valid profile update when a grant fails", async () => {
  const { service, state } = createService();
  await expectNotInWorkspace(() =>
    service.updateVaultAccess(vaultId, actorId, {
      grants: [grant(outsiderId)],
      profileUpdates: [{ userId: memberId, profileId }],
      revokes: [],
      baseVersion: 0,
    }),
  );
  emptyState(state);
});

test("updateVaultAccess rolls back earlier profile updates when a later one fails", async () => {
  const { service, state } = createService();
  await expectNotInWorkspace(() =>
    service.updateVaultAccess(vaultId, actorId, {
      grants: [],
      profileUpdates: [
        { userId: memberId, profileId },
        { userId: outsiderId, profileId },
      ],
      revokes: [],
      baseVersion: 0,
    }),
  );
  emptyState(state);
});

test("updateVaultAccess rolls back grants when revokes lack rotated keys", async () => {
  const { service, state } = createService();
  await assert.rejects(
    () =>
      service.updateVaultAccess(vaultId, actorId, {
        grants: [grant(memberId)],
        profileUpdates: [],
        revokes: [{ userId: actorId }],
        baseVersion: 0,
      } as never),
    (error: unknown) => {
      assert.ok(error instanceof WorkspaceSharedVaultsServiceError);
      assert.equal(error.code, "BAD_REQUEST");
      assert.equal(error.message, "rotatedVaultKeys required when revoking access");
      return true;
    },
  );
  emptyState(state);
});

test("updateVaultAccess grants a workspace member and the owner", async () => {
  const { service, state, commits } = createService();
  await service.updateVaultAccess(vaultId, actorId, {
    grants: [grant(memberId), grant(actorId)],
    profileUpdates: [],
    revokes: [],
    baseVersion: 0,
  });
  assert.equal(commits(), 1);
  assert.equal(state.vaultMembers.get(memberId), "member");
  assert.equal(state.vaultMembers.get(actorId), "owner");
  assert.equal(state.vaultProfiles.get(memberId), profileId);
  assert.equal(state.vaultProfiles.get(actorId), profileId);
  const stored = JSON.parse(state.vaultKeys.get(memberId)!.toString("utf8")) as {
    meta: Record<string, unknown>;
  };
  assert.equal(stored.meta["recipient_user_id"], memberId);
  assert.ok(state.vaultKeys.has(actorId));
});

test("updateVaultAccess runs revokes after the transaction commits", async () => {
  let seenMembers: string[] = [];
  const { service, commits } = createService({
    onRevoke: (state) => {
      seenMembers = [...state.vaultMembers.keys()];
    },
  });
  await service.updateVaultAccess(vaultId, actorId, {
    grants: [grant(memberId)],
    profileUpdates: [],
    revokes: [{ userId: actorId }],
    rotatedVaultKeys: [{ userId: memberId, encryptedVaultKey: hybridWrap(memberId) }],
    encryptedPayload: hybridWrap(actorId),
    baseVersion: 0,
  } as never);
  assert.equal(commits(), 1);
  assert.deepEqual(seenMembers, [memberId]);
});
