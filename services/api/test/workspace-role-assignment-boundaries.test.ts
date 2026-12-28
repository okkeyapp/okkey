/**
 * Role assignment boundaries in WorkspaceMembersService: non-owners cannot change their
 * own role, cannot grant more than they hold, and cannot hand out the built-in admin role.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  WorkspaceMembersService,
  WorkspaceMembersServiceError,
} from "../src/workspace-members/service.ts";
import {
  emptyPermissionsMatrix,
  fullPermissionsMatrix,
  type WorkspacePermissionsMatrix,
  type WorkspaceResourcePermission,
} from "../src/workspace-roles/permissions.ts";
import { entitlementConfig } from "./entitlement-config.ts";

const workspaceId = "1000000000000000100";
const ownerId = "1000000000000000001";
const actorId = "1000000000000000002";
const targetUserId = "1000000000000000003";
const invitationId = "1000000000000000004";
const currentRoleId = "1000000000000000010";
const limitedRoleId = "1000000000000000011";
const aboveRoleId = "1000000000000000012";
const adminRoleId = "1000000000000000013";
const ownerRoleId = "1000000000000000014";
const allVaultsRoleId = "1000000000000000015";
/** Returned for builtin roles with no fixture (e.g. "user") so seeding never inserts. */
const seededBuiltinRoleId = "1000000000000000016";

type RoleFixture = {
  builtinKey: string | null;
  name: string;
  matrix: WorkspacePermissionsMatrix;
};

function matrix(overrides: Partial<Record<keyof WorkspacePermissionsMatrix, Partial<WorkspaceResourcePermission>>>) {
  const base = emptyPermissionsMatrix();
  for (const [resource, cell] of Object.entries(overrides)) {
    const key = resource as keyof WorkspacePermissionsMatrix;
    base[key] = { ...base[key], ...cell };
  }
  return base;
}

/** Roles available in the mocked workspace. */
const roles: Record<string, RoleFixture> = {
  [currentRoleId]: {
    builtinKey: null,
    name: "Current",
    matrix: matrix({ members: { get: 1 } }),
  },
  // Within the actor's permissions (members.get all only).
  [limitedRoleId]: { builtinKey: null, name: "Limited", matrix: matrix({ members: { get: 1 } }) },
  // Above the actor's permissions (vaults.delete).
  [aboveRoleId]: {
    builtinKey: null,
    name: "Above",
    matrix: matrix({ members: { get: 1 }, vaults: { delete: 1 } }),
  },
  // vaults.get = all objects (level 1); an own-only actor (level 2) must not grant it.
  [allVaultsRoleId]: {
    builtinKey: null,
    name: "All vaults",
    matrix: matrix({ members: { get: 1 }, vaults: { get: 1 } }),
  },
  [adminRoleId]: { builtinKey: "admin", name: "Admin", matrix: fullPermissionsMatrix() },
  [ownerRoleId]: { builtinKey: "owner", name: "Owner", matrix: fullPermissionsMatrix() },
};

type Harness = {
  service: WorkspaceMembersService;
  writes: string[];
};

function harness(options: {
  actor: string;
  actorMatrix: WorkspacePermissionsMatrix;
  actorBuiltinKey?: string | null;
  memberInvitedBy?: string;
}): Harness {
  const writes: string[] = [];
  const query = async (sql: string, params?: unknown[]): Promise<unknown[]> => {
    if (sql.includes("SELECT owner_id FROM workspaces")) {
      return [{ owner_id: ownerId }];
    }
    if (sql.includes("FROM workspace_members wm") && sql.includes("r.permissions_json")) {
      return [{ permissions_json: options.actorMatrix }];
    }
    if (sql.includes("FROM workspace_members wm") && sql.includes("r.builtin_key")) {
      return [{ builtin_key: options.actorBuiltinKey ?? null }];
    }
    const normalizedSql = sql.replace(/\s+/g, " ").trim();
    // ensureDefaultWorkspaceRoles: the builtin role lookup must always find an existing role
    // (fixtures have no builtin "user"), so seeding never inserts.
    if (
      normalizedSql ===
      "SELECT id FROM roles WHERE workspace_id = $1 AND builtin_key = $2 LIMIT 1"
    ) {
      const builtinKey = String(params?.[1]);
      const fixtureId = Object.entries(roles).find(([, role]) => role.builtinKey === builtinKey)?.[0];
      return [{ id: fixtureId ?? seededBuiltinRoleId }];
    }
    // ensureDefaultWorkspaceRoles: the owner membership row already exists (no INSERT).
    if (
      normalizedSql ===
      "SELECT id FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 LIMIT 1"
    ) {
      return [{ id: "m-owner" }];
    }
    if (sql.includes("FROM roles")) {
      const role = roles[String(params?.[0])];
      return role
        ? [
            {
              id: params?.[0],
              builtin_key: role.builtinKey,
              name: role.name,
              permissions_json: role.matrix,
            },
          ]
        : [];
    }
    if (sql.includes("FROM workspace_members") && sql.includes("SELECT id, role_id")) {
      return [
        {
          id: "m1",
          role_id: currentRoleId,
          invited_by_user_id: options.memberInvitedBy ?? ownerId,
        },
      ];
    }
    if (sql.includes("FROM workspace_invitations") && sql.includes("SELECT id, status, role_id")) {
      return [
        {
          id: invitationId,
          status: "pending",
          role_id: currentRoleId,
          invited_by_user_id: options.actor,
        },
      ];
    }
    if (sql.includes("SELECT id, email, first_name, last_name FROM users")) {
      return [{ id: options.actor, email: "ada@example.com", first_name: "Ada", last_name: "L" }];
    }
    if (sql.includes("SELECT EXISTS")) {
      return [{ ok: false }];
    }
    // Seeding-only upkeep statements are not role changes made by the service under test.
    const isSeedingWrite =
      normalizedSql.startsWith("UPDATE roles SET permissions_json") ||
      normalizedSql ===
        "UPDATE workspace_members SET role_id = $3 WHERE workspace_id = $1 AND user_id = $2 AND role_id IS NULL";
    if (!isSeedingWrite && /^\s*(UPDATE|INSERT)/.test(sql)) {
      writes.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
    }
    return [];
  };
  const service = new WorkspaceMembersService({
    deploymentMode: "saas",
    db: { query } as never,
    workspaces: {
      findById: async () => ({
        id: workspaceId,
        name: "WS",
        ownerId,
        planTier: "ENTERPRISE",
        createdAt: "",
        updatedAt: "",
      }),
      hasAccess: async () => true,
    },
    publicAppBaseUrl: "http://localhost:5173",
    emailTemplates: { sendWorkspaceInvite: async () => {} },
    config: entitlementConfig(),
  });
  return { service, writes };
}

function isForbidden(error: unknown): boolean {
  return error instanceof WorkspaceMembersServiceError && error.statusCode === 403;
}

test("a non-owner cannot change their own role, even to the same role", async () => {
  const { service, writes } = harness({
    actor: actorId,
    actorMatrix: matrix({ members: { get: 1, put: 1 } }),
  });
  await assert.rejects(
    () => service.updateMemberRole(workspaceId, actorId, actorId, limitedRoleId),
    isForbidden,
  );
  await assert.rejects(
    () => service.updateMemberRole(workspaceId, actorId, actorId, currentRoleId),
    isForbidden,
  );
  assert.equal(writes.length, 0);
});

test("members.put cannot assign a role above its own permissions or the admin role", async () => {
  const { service, writes } = harness({
    actor: actorId,
    actorMatrix: matrix({ members: { get: 1, put: 1 } }),
  });
  await assert.rejects(
    () => service.updateMemberRole(workspaceId, actorId, targetUserId, aboveRoleId),
    isForbidden,
  );
  await assert.rejects(
    () => service.updateMemberRole(workspaceId, actorId, targetUserId, adminRoleId),
    isForbidden,
  );
  assert.equal(writes.length, 0);

  await service.updateMemberRole(workspaceId, actorId, targetUserId, limitedRoleId);
  assert.equal(writes.length, 1);
});

test("an admin member may assign the admin role when its permissions cover it", async () => {
  const { service, writes } = harness({
    actor: actorId,
    actorMatrix: fullPermissionsMatrix(),
    actorBuiltinKey: "admin",
  });
  await service.updateMemberRole(workspaceId, actorId, targetUserId, adminRoleId);
  assert.equal(writes.length, 1);
});

test("an own-only actor cell cannot grant an all-objects cell", async () => {
  const { service, writes } = harness({
    actor: actorId,
    actorMatrix: matrix({ members: { get: 1, put: 2 }, vaults: { get: 2 } }),
    memberInvitedBy: actorId,
  });
  await assert.rejects(
    () => service.updateMemberRole(workspaceId, actorId, targetUserId, allVaultsRoleId),
    isForbidden,
  );
  assert.equal(writes.length, 0);
});

test("members.post cannot invite with an above-permission or admin role", async () => {
  const { service, writes } = harness({
    actor: actorId,
    actorMatrix: matrix({ members: { get: 1, post: 1 } }),
  });
  await assert.rejects(
    () =>
      service.createInvitations(workspaceId, actorId, [
        { email: "ok@example.com", roleId: limitedRoleId },
        { email: "new@example.com", roleId: aboveRoleId },
      ]),
    isForbidden,
  );
  await assert.rejects(
    () => service.createInvitations(workspaceId, actorId, [{ email: "a@example.com", roleId: adminRoleId }]),
    isForbidden,
  );
  assert.equal(writes.length, 0);

  const created = await service.createInvitations(workspaceId, actorId, [
    { email: "fine@example.com", roleId: limitedRoleId },
  ]);
  assert.equal(created.created.length, 1);
});

test("a member without members.post cannot create an invitation", async () => {
  const { service, writes } = harness({
    actor: actorId,
    actorMatrix: matrix({ members: { get: 1 } }),
  });
  await assert.rejects(
    () =>
      service.createInvitations(workspaceId, actorId, [
        { email: "fine@example.com", roleId: limitedRoleId },
      ]),
    isForbidden,
  );
  assert.equal(writes.length, 0);
});

test("members.put cannot move a pending invitation above its permissions or to admin", async () => {
  const { service, writes } = harness({
    actor: actorId,
    actorMatrix: matrix({ members: { get: 1, post: 1, put: 1 } }),
  });
  await assert.rejects(
    () => service.updateInvitationRole(workspaceId, actorId, invitationId, aboveRoleId),
    isForbidden,
  );
  await assert.rejects(
    () => service.updateInvitationRole(workspaceId, actorId, invitationId, adminRoleId),
    isForbidden,
  );
  assert.equal(writes.length, 0);

  await service.updateInvitationRole(workspaceId, actorId, invitationId, limitedRoleId);
  assert.equal(writes.length, 1);
});

test("the owner can assign any role except owner", async () => {
  const { service, writes } = harness({ actor: ownerId, actorMatrix: fullPermissionsMatrix() });
  await service.updateMemberRole(workspaceId, ownerId, targetUserId, adminRoleId);
  await service.updateMemberRole(workspaceId, ownerId, targetUserId, aboveRoleId);
  await service.updateInvitationRole(workspaceId, ownerId, invitationId, adminRoleId);
  const created = await service.createInvitations(workspaceId, ownerId, [
    { email: "admin@example.com", roleId: adminRoleId },
  ]);
  assert.equal(created.created.length, 1);
  assert.equal(writes.length, 4);

  await assert.rejects(
    () => service.updateMemberRole(workspaceId, ownerId, targetUserId, ownerRoleId),
    (error: unknown) => error instanceof WorkspaceMembersServiceError && error.statusCode === 400,
  );
  await assert.rejects(
    () => service.updateInvitationRole(workspaceId, ownerId, invitationId, ownerRoleId),
    (error: unknown) => error instanceof WorkspaceMembersServiceError && error.statusCode === 400,
  );
  await assert.rejects(
    () =>
      service.createInvitations(workspaceId, ownerId, [{ email: "o@example.com", roleId: ownerRoleId }]),
    (error: unknown) => error instanceof WorkspaceMembersServiceError && error.statusCode === 400,
  );
});
