import { getApiBaseUrl } from "../api/client";
import {
  setBackendDeploymentMode,
  setBackendEnterpriseLicenseBuildPastUpdatesUntil,
  setBackendEnterpriseLicenseExpiresAt,
  setBackendEnterpriseLicenseLapsed,
  setBackendEnterpriseLicenseManagementAvailable,
  setBackendEnterpriseModulesActive,
} from "./planEntitlements";
import type { DeploymentMode } from "@okkey/types";

type PublicFeaturesResponse = {
  enterpriseModulesActive?: unknown;
  enterpriseLicenseManagementAvailable?: unknown;
  deploymentMode?: unknown;
  enterpriseLicenseLapsed?: unknown;
  enterpriseLicenseExpiresAt?: unknown;
  enterpriseLicenseBuildPastUpdatesUntil?: unknown;
};

/**
 * Probe API GET /public/features so Vite ACTIVE cannot show EE UI when the backend is FREE,
 * and so hosted mode is taken only from the API effective mode (never from Vite alone).
 * Fail-open on network errors for modules (keep Vite flag) — only downgrade on an explicit `false`.
 * License-management availability stays fail-closed until the API reports `true`.
 * Hosted mode stays self-hosted until the API reports `saas`.
 * Soft-lock / expiry stay unset until the API reports them explicitly.
 */
export async function syncBackendEnterpriseModules(): Promise<void> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/public/features`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      return;
    }
    const body = (await response.json()) as PublicFeaturesResponse;
    if (typeof body.enterpriseModulesActive === "boolean") {
      setBackendEnterpriseModulesActive(body.enterpriseModulesActive);
    }
    if (typeof body.enterpriseLicenseManagementAvailable === "boolean") {
      setBackendEnterpriseLicenseManagementAvailable(body.enterpriseLicenseManagementAvailable);
    }
    if (body.deploymentMode === "saas" || body.deploymentMode === "self_hosted") {
      setBackendDeploymentMode(body.deploymentMode as DeploymentMode);
    }
    if (typeof body.enterpriseLicenseLapsed === "boolean") {
      setBackendEnterpriseLicenseLapsed(body.enterpriseLicenseLapsed);
    }
    if (body.enterpriseLicenseExpiresAt === null) {
      setBackendEnterpriseLicenseExpiresAt(null);
    } else if (typeof body.enterpriseLicenseExpiresAt === "string") {
      setBackendEnterpriseLicenseExpiresAt(body.enterpriseLicenseExpiresAt);
    }
    if (typeof body.enterpriseLicenseBuildPastUpdatesUntil === "boolean") {
      setBackendEnterpriseLicenseBuildPastUpdatesUntil(body.enterpriseLicenseBuildPastUpdatesUntil);
    }
  } catch {
    // API unreachable during boot — keep Vite-only module entitlements;
    // license management and hosted mode stay fail-closed until a successful probe.
  }
}
