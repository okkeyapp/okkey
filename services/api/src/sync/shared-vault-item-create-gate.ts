import type { VaultRecord, WorkspaceRecord } from "../storage/repositories.ts";
import type { PlanEntitlementRuntimeConfig } from "../plan-entitlements.ts";
import {
  evaluateSharedVaultItemWriteGate,
  type SharedVaultItemWriteGateResult,
} from "./shared-vault-item-write-gate.ts";

export type SharedVaultItemCreateGateResult = SharedVaultItemWriteGateResult;

/**
 * When `sharedVaults` is off, existing shared vaults stay readable/editable, but ITEM_CREATE
 * (including move-into shared) requires the feature. A license / SaaS subscription lapse
 * soft-locks shared-vault item creates with {@link PLAN_LICENSE_LAPSED}.
 */
export function evaluateSharedVaultItemCreateGate(input: {
  vault: VaultRecord;
  workspace: WorkspaceRecord | null;
  config: PlanEntitlementRuntimeConfig;
}): SharedVaultItemCreateGateResult {
  return evaluateSharedVaultItemWriteGate({
    ...input,
    eventType: "ITEM_CREATE",
  });
}
