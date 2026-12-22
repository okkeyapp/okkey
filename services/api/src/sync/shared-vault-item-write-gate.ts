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
 * Shared (org/team) vault item mutations when a license / SaaS subscription has lapsed.
 * Personal vaults are never gated here. Reads stay allowed.
 *
 * - Lapsed → `ITEM_CREATE` / any `ITEM_UPDATE` (incl. soft-delete flag / restore) → 402 {@link PLAN_LICENSE_LAPSED}
 * - Lapsed → `ITEM_DELETE` (Recently deleted) / `ITEM_PURGE` stay allowed
 * - Ciphertext is opaque, so soft-delete after lapse must use `ITEM_DELETE` (tombstone), never
 *   an `ITEM_UPDATE` that could smuggle a new encryptedBlob behind `itemSoftDeleted=true`
 * - Not lapsed, `sharedVaults` off → only `ITEM_CREATE` (incl. move-into) → 403
 * - `ITEM_UPDATE` / `ITEM_DELETE` / `ITEM_PURGE` stay allowed when the feature is merely unavailable
 *   (existing shared vaults remain editable after a plan downgrade that is not a lapse)
 */
export function evaluateSharedVaultItemWriteGate(input: {
  vault: VaultRecord;
  workspace: WorkspaceRecord | null;
  config: PlanEntitlementRuntimeConfig;
  eventType: SharedVaultItemMutation;
  /** Soft-delete hint from the append request (unused after lapse; kept for call-site compatibility). */
  itemSoftDeleted?: boolean | null;
  /** True when the referenced item is already in Recently deleted (unused after lapse). */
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
