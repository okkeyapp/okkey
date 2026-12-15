import {
  PLAN_LICENSE_LAPSED,
  PLAN_LICENSE_LAPSED_MESSAGE,
  PLAN_LICENSE_LAPSED_STATUS,
  isPlanLicenseLapsed,
} from "@okkey/types";

import type { VaultRecord, WorkspaceRecord } from "../storage/repositories.ts";
import {
  workspaceHasPlanFeature,
  workspacePlanFeatureWriteDecision,
  type PlanEntitlementRuntimeConfig,
} from "../plan-entitlements.ts";

export type SharedVaultItemMutation =
  | "ITEM_CREATE"
  | "ITEM_UPDATE"
  | "ITEM_DELETE"
  | "ITEM_PURGE";

export type SharedVaultItemWriteGateResult =
  | { ok: true }
  | {
      ok: false;
      code: typeof PLAN_LICENSE_LAPSED | "PLAN_FEATURE_REQUIRED" | "WORKSPACE_NOT_FOUND";
      statusCode: number;
      message: string;
    };

/**
 * True when an ITEM_UPDATE is only the soft-delete transition into Recently deleted.
 * Ciphertext is opaque to the server, so purity is the soft-delete flag flip:
 * `itemSoftDeleted=true` and the item is not already in the soft-delete index.
 * A second UPDATE while already soft-deleted would smuggle an edit and is rejected.
 */
export function isPureSharedVaultSoftDeleteUpdate(input: {
  eventType: SharedVaultItemMutation;
  itemSoftDeleted?: boolean | null;
  alreadySoftDeleted?: boolean;
}): boolean {
  return (
    input.eventType === "ITEM_UPDATE" &&
    input.itemSoftDeleted === true &&
    input.alreadySoftDeleted !== true
  );
}

/**
 * Shared (org/team) vault item mutations when a license / SaaS subscription has lapsed.
 * Personal vaults are never gated here. Reads stay allowed.
 *
 * - Lapsed → `ITEM_CREATE` / content `ITEM_UPDATE` / restore → 402 {@link PLAN_LICENSE_LAPSED}
 * - Lapsed → pure soft-delete `ITEM_UPDATE` (`itemSoftDeleted=true`, not already trashed) allowed
 * - Lapsed → `ITEM_DELETE` / `ITEM_PURGE` stay allowed
 * - Restore (`ITEM_UPDATE` with `itemSoftDeleted=false`) is treated as an edit and blocked
 * - Not lapsed, `sharedVaults` off → only `ITEM_CREATE` (incl. move-into) → 403
 * - `ITEM_UPDATE` / `ITEM_DELETE` / `ITEM_PURGE` stay allowed when the feature is merely unavailable
 *   (existing shared vaults remain editable after a plan downgrade that is not a lapse)
 */
export function evaluateSharedVaultItemWriteGate(input: {
  vault: VaultRecord;
  workspace: WorkspaceRecord | null;
  config: PlanEntitlementRuntimeConfig;
  eventType: SharedVaultItemMutation;
  /** Soft-delete hint from the append request (ITEM_UPDATE path used by web). */
  itemSoftDeleted?: boolean | null;
  /** True when the referenced item is already in Recently deleted. */
  alreadySoftDeleted?: boolean;
}): SharedVaultItemWriteGateResult {
  if (input.vault.isPersonal) {
    return { ok: true };
  }

  // Soft-lock from config alone (workspace row optional for UPDATE/DELETE fixtures).
  if (
    isPlanLicenseLapsed({
      enterpriseLicenseLapsed: input.config.enterpriseLicenseLapsed === true,
    })
  ) {
    if (input.eventType === "ITEM_DELETE" || input.eventType === "ITEM_PURGE") {
      return { ok: true };
    }
    if (isPureSharedVaultSoftDeleteUpdate(input)) {
      return { ok: true };
    }
    return {
      ok: false,
      code: PLAN_LICENSE_LAPSED,
      statusCode: PLAN_LICENSE_LAPSED_STATUS,
      message: PLAN_LICENSE_LAPSED_MESSAGE,
    };
  }

  if (input.eventType !== "ITEM_CREATE") {
    return { ok: true };
  }

  if (!input.workspace) {
    return {
      ok: false,
      code: "WORKSPACE_NOT_FOUND",
      statusCode: 404,
      message: "workspace not found",
    };
  }

  const write = workspacePlanFeatureWriteDecision(input.config, input.workspace, "sharedVaults");
  if (write.allowed) {
    return { ok: true };
  }
  if (write.code === PLAN_LICENSE_LAPSED) {
    return {
      ok: false,
      code: PLAN_LICENSE_LAPSED,
      statusCode: write.status,
      message: write.message,
    };
  }
  if (!workspaceHasPlanFeature(input.config, input.workspace, "sharedVaults")) {
    return {
      ok: false,
      code: "PLAN_FEATURE_REQUIRED",
      statusCode: 403,
      message: "shared vaults are not available on this plan",
    };
  }
  return { ok: true };
}
