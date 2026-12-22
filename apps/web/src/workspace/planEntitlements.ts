import {
  hasPlanFeature,
  normalizePlanTier,
  planEntitlementOptionsFromWorkspace,
  planFeatureAccess,
  resolveEntitlementPlanTier,
  resolveLicenseExpiryBannerThreshold,
  licenseExpiryDaysRemaining,
  type DeploymentMode,
  type LicenseExpiryBannerThreshold,
  type PlanEntitlementOptions,
  type PlanFeature,
  type PlanFeatureAccess,
  type PlanFeatureOverrides,
  type PlanTier,
} from "@okkey/types";

type WorkspaceLike = {
  planTier?: string | null;
  planCustomOverride?: boolean | null;
  planFeatureOverrides?: PlanFeatureOverrides | null;
};

type PlanEntitlementsListener = () => void;

/**
 * Backend modules flag from GET /public/features.
 * `null` = not probed yet (fall back to Vite-only).
 * `false` = API has modules off → hide EE Create/License UI even if Vite ACTIVE.
 */
let backendEnterpriseModulesActive: boolean | null = null;

/**
 * Backend license-management flag from GET /public/features.
 * True when the sibling enterprise plugin is loaded (license UI available).
 * Independent of {@link backendEnterpriseModulesActive}; does not unlock modules.
 * `null` = not probed yet.
 */
let backendEnterpriseLicenseManagementAvailable: boolean | null = null;

/**
 * Effective deployment mode from GET /public/features.
 * `null` = not probed yet. Hosted is never taken from Vite alone.
 */
let backendDeploymentMode: DeploymentMode | null = null;

/**
 * Soft-lock flag from GET /public/features (self-hosted license or SaaS subscription).
 * `null` = not probed yet (treat as not lapsed).
 */
let backendEnterpriseLicenseLapsed: boolean | null = null;

/**
 * License end instant (ISO-8601) from GET /public/features.
 * On self-hosted this is updates-until. `null` = not probed / unset.
 */
let backendEnterpriseLicenseExpiresAt: string | null = null;

/**
 * Self-hosted: build released after updates-until (Free mode).
 * `null` = not probed yet (treat as false).
 */
let backendEnterpriseLicenseBuildPastUpdatesUntil: boolean | null = null;

/** Bumped on every probe-cache mutation so React can subscribe via useSyncExternalStore. */
let planEntitlementsRevision = 0;
const planEntitlementsListeners = new Set<PlanEntitlementsListener>();

function notifyPlanEntitlementsListeners(): void {
  planEntitlementsRevision += 1;
  for (const listener of planEntitlementsListeners) {
    listener();
  }
}

/** Subscribe to `/public/features` probe cache updates (sidebar badge, plan gates). */
export function subscribeWebPlanEntitlements(listener: PlanEntitlementsListener): () => void {
  planEntitlementsListeners.add(listener);
  return () => {
    planEntitlementsListeners.delete(listener);
  };
}

/** Snapshot for {@link subscribeWebPlanEntitlements} / useSyncExternalStore. */
export function getWebPlanEntitlementsRevision(): number {
  return planEntitlementsRevision;
}

/** Apply API probe result so web entitlements cannot exceed backend modules. */
export function setBackendEnterpriseModulesActive(active: boolean): void {
  if (backendEnterpriseModulesActive === active) {
    return;
  }
  backendEnterpriseModulesActive = active;
  notifyPlanEntitlementsListeners();
}

/**
 * Apply API probe: sibling plugin loaded → license management UI may be shown.
 * Does not enable gated features.
 */
export function setBackendEnterpriseLicenseManagementAvailable(available: boolean): void {
  if (backendEnterpriseLicenseManagementAvailable === available) {
    return;
  }
  backendEnterpriseLicenseManagementAvailable = available;
  notifyPlanEntitlementsListeners();
}

/** Apply API effective deployment mode (hosted only after plugin confirmation). */
export function setBackendDeploymentMode(mode: DeploymentMode): void {
  const next = mode === "saas" ? "saas" : "self_hosted";
  if (backendDeploymentMode === next) {
    return;
  }
  backendDeploymentMode = next;
  notifyPlanEntitlementsListeners();
}

/** Apply API soft-lock flag (shared vaults / seats / paid-feature writes after lapse). */
export function setBackendEnterpriseLicenseLapsed(lapsed: boolean): void {
  if (backendEnterpriseLicenseLapsed === lapsed) {
    return;
  }
  backendEnterpriseLicenseLapsed = lapsed;
  notifyPlanEntitlementsListeners();
}

/** Apply API license end instant for pre-expiry banners. */
export function setBackendEnterpriseLicenseExpiresAt(expiresAtIso: string | null): void {
  const next =
    typeof expiresAtIso === "string" && expiresAtIso.trim() !== "" ? expiresAtIso.trim() : null;
  if (backendEnterpriseLicenseExpiresAt === next) {
    return;
  }
  backendEnterpriseLicenseExpiresAt = next;
  notifyPlanEntitlementsListeners();
}

/** Apply API build-past-updates-until flag (self-hosted Free-after-new-build). */
export function setBackendEnterpriseLicenseBuildPastUpdatesUntil(past: boolean): void {
  if (backendEnterpriseLicenseBuildPastUpdatesUntil === past) {
    return;
  }
  backendEnterpriseLicenseBuildPastUpdatesUntil = past;
  notifyPlanEntitlementsListeners();
}

/** Test helper — reset probe cache between vitest cases. */
export function resetBackendEnterpriseModulesActiveForTests(): void {
  backendEnterpriseModulesActive = null;
  backendEnterpriseLicenseManagementAvailable = null;
  backendDeploymentMode = null;
  backendEnterpriseLicenseLapsed = null;
  backendEnterpriseLicenseExpiresAt = null;
  backendEnterpriseLicenseBuildPastUpdatesUntil = null;
  notifyPlanEntitlementsListeners();
}

function viteEnterpriseModulesActive(): boolean {
  const active = import.meta.env.VITE_ENTERPRISE_MODULES_ACTIVE;
  if (active === "true" || active === "false") {
    return active === "true";
  }
  return import.meta.env.VITE_ENTERPRISE_MODULES === "true";
}

/**
 * Effective modules flag after Vite fail-closed resolve, AND-gated by API probe when known.
 * Prefer `VITE_ENTERPRISE_MODULES_ACTIVE` (set by vite.config); fall back to bootstrap env.
 */
export function webEnterpriseModulesActive(): boolean {
  const viteActive = viteEnterpriseModulesActive();
  if (!viteActive) {
    return false;
  }
  if (backendEnterpriseModulesActive === false) {
    return false;
  }
  return true;
}

/**
 * Whether self-hosted license management UI is available (plugin installed).
 * Requires an explicit API `true` from `/public/features`. Does not unlock modules.
 * A Vite sibling alias alone is not enough — wait for the probe.
 */
export function webEnterpriseLicenseManagementAvailable(): boolean {
  return backendEnterpriseLicenseManagementAvailable === true;
}

/**
 * Effective deployment mode for entitlements and UI.
 * Hosted (`saas`) only when the API reported confirmed hosted mode.
 * A Vite env value alone never makes the client hosted.
 */
export function webDeploymentMode(): DeploymentMode {
  if (backendDeploymentMode === "saas") {
    return "saas";
  }
  return "self_hosted";
}

/** True when the API reported a license / SaaS subscription soft-lock. */
export function webEnterpriseLicenseLapsed(): boolean {
  return backendEnterpriseLicenseLapsed === true;
}

/** License / subscription end instant from the API probe, or null. */
export function webEnterpriseLicenseExpiresAt(): string | null {
  return backendEnterpriseLicenseExpiresAt;
}

/**
 * True when the API reported this Enterprise build is after updates-until.
 * Self-hosted only; SaaS ignores the flag.
 */
export function webEnterpriseLicenseBuildPastUpdatesUntil(): boolean {
  return (
    webDeploymentMode() === "self_hosted" &&
    backendEnterpriseLicenseBuildPastUpdatesUntil === true
  );
}

/**
 * Pre-expiry banner threshold for admins (30 / 7 / 1), or null.
 * Uses UTC calendar-day math against the server-provided end date
 * (updates-until on self-hosted). Shown for both self-hosted and SaaS when an
 * end date is published. Hidden after lapse or when the running build is past
 * updates-until.
 */
export function webLicenseExpiryBannerThreshold(
  nowMs: number = Date.now(),
): LicenseExpiryBannerThreshold | null {
  if (webEnterpriseLicenseLapsed() || webEnterpriseLicenseBuildPastUpdatesUntil()) {
    return null;
  }
  return resolveLicenseExpiryBannerThreshold(
    licenseExpiryDaysRemaining(webEnterpriseLicenseExpiresAt(), nowMs),
  );
}

export function webPlanEntitlementOptions(workspace?: WorkspaceLike | null): PlanEntitlementOptions {
  return {
    ...planEntitlementOptionsFromWorkspace(workspace ?? {}),
    deploymentMode: webDeploymentMode(),
    enterpriseModulesActive: webEnterpriseModulesActive(),
    ...(webEnterpriseLicenseLapsed() ? { enterpriseLicenseLapsed: true } : {}),
  };
}

/**
 * Catalog tier for plan labels and the settings plan page on this client.
 * Self-hosted with modules → ENTERPRISE. Self-hosted without modules → FREE.
 * Stored `plan_tier` is ignored on self-host. Confirmed hosted → workspace `plan_tier`.
 * Feature writes follow the same resolution via {@link webPlanFeatureAccess}.
 */
export function webDisplayPlanTier(workspace?: WorkspaceLike | null): PlanTier {
  if (webDeploymentMode() === "self_hosted") {
    return resolveEntitlementPlanTier(workspace?.planTier, webPlanEntitlementOptions(workspace));
  }
  return normalizePlanTier(workspace?.planTier);
}

/**
 * Web feature gate for create and update.
 * Self-hosted modules on → ENTERPRISE for every stored `plan_tier`.
 * Self-hosted modules off → FREE for every stored `plan_tier`.
 * Confirmed hosted → `plan_tier`.
 */
export function workspaceHasPlanFeature(
  workspace: WorkspaceLike | null | undefined,
  feature: PlanFeature,
): boolean {
  return hasPlanFeature(workspace?.planTier, feature, webPlanEntitlementOptions(workspace));
}

/** Granted, lapsed, or unavailable for this client. */
export function webPlanFeatureAccess(
  workspace: WorkspaceLike | null | undefined,
  feature: PlanFeature,
): PlanFeatureAccess {
  return planFeatureAccess(workspace?.planTier, feature, webPlanEntitlementOptions(workspace));
}

/**
 * Enterprise-module screens stay visible after a license lapses.
 * `true` hides create and edit. List and delete stay available.
 */
export function webEnterpriseModuleReadOnly(
  workspace: WorkspaceLike | null | undefined,
  feature: PlanFeature,
): boolean {
  return webPlanFeatureAccess(workspace, feature) !== "granted";
}

/**
 * Shared org/team vault item create/update soft-lock after a license / SaaS subscription lapse.
 * Personal vaults are not affected. Delete stays allowed separately.
 */
export function webSharedVaultItemsReadOnly(): boolean {
  return webEnterpriseLicenseLapsed();
}

/**
 * Whether to mount enterprise UI surfaces (device recovery approval, trusted
 * contacts invite/share-release, capsule approval).
 * Confirmed hosted → billing `plan_tier` for the feature.
 * Self-hosted → `enterpriseModulesActive` (license-gated modules).
 */
export function webEnterpriseSurfaceEnabled(
  workspace: WorkspaceLike | null | undefined,
  feature: PlanFeature,
): boolean {
  if (webDeploymentMode() === "saas") {
    return workspaceHasPlanFeature(workspace, feature);
  }
  return webEnterpriseModulesActive();
}
