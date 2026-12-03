/**
 * Lightweight probe of GET /public/features for shared-vault read-only UI.
 * Mirrors the web soft-lock flag without pulling the web entitlement module.
 */

let licenseLapsed: boolean | null = null;
let deploymentMode: "self_hosted" | "saas" | null = null;

export function setExtensionEnterpriseLicenseLapsed(lapsed: boolean): void {
  licenseLapsed = lapsed;
}

export function setExtensionDeploymentMode(mode: "self_hosted" | "saas"): void {
  deploymentMode = mode;
}

export function resetExtensionEnterpriseLicenseStateForTests(): void {
  licenseLapsed = null;
  deploymentMode = null;
}

/** True when self-hosted soft-lock applies (shared vaults read-only). */
export function extensionSharedVaultItemsReadOnly(): boolean {
  return deploymentMode !== "saas" && licenseLapsed === true;
}

export async function syncExtensionEnterpriseLicenseState(apiBaseUrl: string): Promise<void> {
  try {
    const response = await fetch(`${apiBaseUrl.replace(/\/$/, "")}/public/features`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      return;
    }
    const body = (await response.json()) as {
      enterpriseLicenseLapsed?: unknown;
      deploymentMode?: unknown;
    };
    if (body.deploymentMode === "saas" || body.deploymentMode === "self_hosted") {
      setExtensionDeploymentMode(body.deploymentMode);
    }
    if (typeof body.enterpriseLicenseLapsed === "boolean") {
      setExtensionEnterpriseLicenseLapsed(body.enterpriseLicenseLapsed);
    }
  } catch {
    // Unreachable API — leave prior / unset state (fail-open until known lapse).
  }
}
