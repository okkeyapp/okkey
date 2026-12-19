/**
 * Workspace commercial plan tiers (Core).
 * Product groups: personal (FREE / PREMIUM) and business (TEAM / ENTERPRISE).
 * Selective “by request” plans use {@link PlanCustomOverride} — not a separate tier value.
 */
export type PlanTier = "FREE" | "PREMIUM" | "TEAM" | "ENTERPRISE";

/**
 * Feature flags gated by {@link PlanTier}.
 * Call sites must use {@link hasPlanFeature} (optionally with custom overrides).
 */
export type PlanFeature =
  | "capsules"
  | "capsuleAccessSettings"
  | "customWorkspaceRoles"
  | "customWorkspaceProfiles"
  | "sharedVaults"
  | "additionalWorkspaceMembers"
  | "paidPlanBadge"
  | "accountRecovery"
  | "trustedContacts"
  | "filesInItems"
  | "filesInCapsules"
  | "monitoring"
  | "storageQuotas"
  | "auditLog"
  /** External IdP first-factor (SSO). ENTERPRISE-only. */
  | "sso"
  /** Directory provisioning (SCIM). ENTERPRISE-only. */
  | "scim";

/** Per-feature overrides when {@link PlanCustomOverride.enabled} is true. */
export type PlanFeatureOverrides = Partial<Record<PlanFeature, boolean>>;

/**
 * Custom / “by request” plan: keep a catalog {@link PlanTier} for billing display,
 * and selectively enable or disable features via overrides.
 * Overrides do not change {@link PlanQuotaLimits}.
 */
export type PlanCustomOverride = {
  enabled: boolean;
  featureOverrides: PlanFeatureOverrides;
};

/**
 * Encrypted workspace storage ceiling.
 * `baseMb === null` means no ceiling (self-hosted).
 * Otherwise the limit is `baseMb + perMemberMb * active members` (owner included).
 */
export type WorkspaceStorageQuota = {
  /** MiB included before the per-member allowance. null = no ceiling. */
  baseMb: number | null;
  /** Extra MiB for each active member, including the owner. Ignored when `baseMb` is null. */
  perMemberMb: number;
};

/** Resolved storage ceiling plus current usage, for clients that already read plan quotas. */
export type WorkspaceStorageQuotaStatus = WorkspaceStorageQuota & {
  /** Resolved ceiling in MiB. null = no ceiling. */
  limitMb: number | null;
  /** Resolved ceiling in bytes (1024-based MiB). null = no ceiling. */
  limitBytes: number | null;
  /** Bytes of encrypted workspace content currently stored. */
  usedBytes: number;
  /** Active workspace members, including the owner. */
  activeMemberCount: number;
};

/** HTTP error code when a write would exceed the workspace storage ceiling. */
export const PLAN_QUOTA_EXCEEDED = "PLAN_QUOTA_EXCEEDED";

/**
 * HTTP error code when a paid plan / license has lapsed (SaaS subscription or self-hosted license).
 * Create and update of paid features are rejected. Read, list, and delete stay allowed.
 * Shared-vault item create/update soft-lock the same way; item delete stays allowed.
 */
export const PLAN_LICENSE_LAPSED = "PLAN_LICENSE_LAPSED";

/** Payment Required: the installed edition is present, the paid plan is not. */
export const PLAN_LICENSE_LAPSED_STATUS = 402;

export const PLAN_LICENSE_LAPSED_MESSAGE =
  "this feature requires an active paid plan";

/**
 * Features that belong to installed enterprise modules.
 * When a license check marks the edition lapsed they stay readable and deletable,
 * and writes are rejected. Core FREE features (shared vaults, files on self-host, capsules,
 * member seats, password monitoring) are not in this set. `workspaces.plan_tier` does not select that state.
 */
export const ENTERPRISE_MODULE_FEATURES = [
  "capsuleAccessSettings",
  "customWorkspaceRoles",
  "customWorkspaceProfiles",
  "accountRecovery",
  "trustedContacts",
  "auditLog",
  "sso",
  "scim",
] as const satisfies readonly PlanFeature[];

/**
 * Core seat / shared-vault growth features that soft-lock on a license / subscription lapse.
 * Existing shared vaults and members stay readable and deletable; creates, member invites,
 * and shared-vault item create/update are rejected with {@link PLAN_LICENSE_LAPSED}.
 * Shared-vault item delete stays allowed. Personal vaults are not gated by this set.
 */
export const LICENSE_GROWTH_FEATURES = [
  "sharedVaults",
  "additionalWorkspaceMembers",
] as const satisfies readonly PlanFeature[];

/**
 * Catalog features that are off on SaaS FREE (paid features).
 * After a SaaS subscription lapse these stay readable and deletable; create/update soft-lock.
 * Self-hosted FREE may still grant some via {@link SELF_HOSTED_FREE_EXTRA}.
 */
export const SAAS_PAID_FEATURES = [
  "capsuleAccessSettings",
  "customWorkspaceRoles",
  "customWorkspaceProfiles",
  "paidPlanBadge",
  "accountRecovery",
  "trustedContacts",
  "filesInItems",
  "filesInCapsules",
  "auditLog",
] as const satisfies readonly PlanFeature[];

const ENTERPRISE_MODULE_FEATURE_SET: ReadonlySet<string> = new Set(ENTERPRISE_MODULE_FEATURES);
const LICENSE_GROWTH_FEATURE_SET: ReadonlySet<string> = new Set(LICENSE_GROWTH_FEATURES);
const SAAS_PAID_FEATURE_SET: ReadonlySet<string> = new Set(SAAS_PAID_FEATURES);

export function isEnterpriseModuleFeature(feature: PlanFeature): boolean {
  return ENTERPRISE_MODULE_FEATURE_SET.has(feature);
}

export function isLicenseGrowthFeature(feature: PlanFeature): boolean {
  return LICENSE_GROWTH_FEATURE_SET.has(feature);
}

export function isSaasPaidFeature(feature: PlanFeature): boolean {
  return SAAS_PAID_FEATURE_SET.has(feature);
}

/** Pre-expiry admin banner windows (inclusive day thresholds). */
export type LicenseExpiryBannerThreshold = 30 | 7 | 1;

const MS_PER_UTC_DAY = 24 * 60 * 60 * 1000;

/** UTC calendar date as epoch-ms at 00:00:00.000Z (timezone-safe day math). */
export function utcCalendarDayMs(epochMs: number): number {
  const date = new Date(epochMs);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * Whole UTC calendar days from `now` until the license end date.
 * Positive = not yet expired; `0` = expiry day; negative = already past.
 * Returns `null` when `expiresAtIso` is missing or unparseable.
 */
export function licenseExpiryDaysRemaining(
  expiresAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (typeof expiresAtIso !== "string" || expiresAtIso.trim() === "") {
    return null;
  }
  const expiresMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(expiresMs)) {
    return null;
  }
  return Math.round((utcCalendarDayMs(expiresMs) - utcCalendarDayMs(nowMs)) / MS_PER_UTC_DAY);
}

/**
 * Which pre-expiry banner to show for admins.
 * Windows: 30…8 → 30, 7…2 → 7, 1 → 1. Outside (31+, 0, past) → null
 * (0 / past use the existing lapsed note instead).
 */
export function resolveLicenseExpiryBannerThreshold(
  daysRemaining: number | null | undefined,
): LicenseExpiryBannerThreshold | null {
  if (daysRemaining == null || !Number.isFinite(daysRemaining)) {
    return null;
  }
  if (daysRemaining > 30 || daysRemaining <= 0) {
    return null;
  }
  if (daysRemaining > 7) {
    return 30;
  }
  if (daysRemaining > 1) {
    return 7;
  }
  return 1;
}

/** How a plan feature applies: full use, installed-but-unpaid, or absent. */
export type PlanFeatureAccess = "granted" | "lapsed" | "unavailable";

export type PlanFeatureWriteDecision =
  | { allowed: true }
  | {
      allowed: false;
      code: typeof PLAN_LICENSE_LAPSED;
      status: typeof PLAN_LICENSE_LAPSED_STATUS;
      message: string;
    }
  | {
      allowed: false;
      code: "PLAN_FEATURE_REQUIRED";
      status: 403;
      message: string;
    };

/** Soft numeric limits associated with a catalog tier (null = unlimited). */
export type PlanQuotaLimits = {
  /**
   * Max members beyond the owner. The owner does not consume this quota.
   * Comparisons must use member rows excluding the workspace owner.
   */
  maxAdditionalMembers: number | null;
  /** Max shared vaults. The personal vault is separate and always allowed. */
  maxSharedVaults: number | null;
  /** Soft attachment / file storage budget in MiB. Not the enforced content ceiling. */
  maxAttachmentStorageMb: number | null;
  /** Encrypted content budget (items, notes, capsules, and files). */
  storageQuota: WorkspaceStorageQuota;
};

/** Product deployment mode (API `OKKEY_DEPLOYMENT_MODE` / web `VITE_DEPLOYMENT_MODE`). */
export type DeploymentMode = "self_hosted" | "saas";

export type PlanEntitlementOptions = {
  customOverride?: boolean | null;
  featureOverrides?: PlanFeatureOverrides | null;
  /**
   * Self-hosted: loaded modules → ENTERPRISE matrix and quotas. No modules → FREE matrix
   * (plus {@link SELF_HOSTED_FREE_EXTRA} and {@link SELF_HOSTED_FREE_QUOTA_OVERRIDES}).
   * `workspaces.plan_tier` is ignored for every stored value.
   * SaaS / omitted mode: catalog `plan_tier`.
   */
  deploymentMode?: DeploymentMode | null;
  /**
   * True only when optional modules are entitlement-active (plugin loaded and
   * license verified). Env flags alone must not set this on self-host.
   */
  enterpriseModulesActive?: boolean | null;
  /**
   * Explicit license / subscription-lapsed signal. Not derived from `plan_tier`.
   * Plugin/billing sets this when a self-hosted license or SaaS subscription has
   * lapsed — independent of {@link enterpriseModulesActive} / verification.
   * Leave unset by default (fail-closed). When set:
   * - create/update of paid features and {@link LICENSE_GROWTH_FEATURES} soft-lock
   * - read / list / delete stay allowed
   * - self-hosted quotas fall back to self-hosted FREE; SaaS keeps catalog
   *   `plan_tier` quotas (no Free-quota 403 for excess seats/vaults — growth
   *   is rejected with {@link PLAN_LICENSE_LAPSED} instead)
   */
  enterpriseLicenseLapsed?: boolean | null;
};

export const PLAN_TIERS: readonly PlanTier[] = [
  "FREE",
  "PREMIUM",
  "TEAM",
  "ENTERPRISE",
] as const;

export const PLAN_FEATURES: readonly PlanFeature[] = [
  "capsules",
  "capsuleAccessSettings",
  "customWorkspaceRoles",
  "customWorkspaceProfiles",
  "sharedVaults",
  "additionalWorkspaceMembers",
  "paidPlanBadge",
  "accountRecovery",
  "trustedContacts",
  "filesInItems",
  "filesInCapsules",
  "monitoring",
  "storageQuotas",
  "auditLog",
  "sso",
  "scim",
] as const;

/**
 * Retired catalog token. Migration rewrites stored rows to PREMIUM.
 * This is the only reader of that token: unmigrated rows and callers that
 * still pass it are treated as PREMIUM. Custom overrides on those rows are
 * left unchanged.
 */
const LEGACY_FAMILY_PLAN_TIER = "FAMILY";

const FREE_FEATURES = {
  capsules: true,
  capsuleAccessSettings: false,
  customWorkspaceRoles: false,
  customWorkspaceProfiles: false,
  sharedVaults: true,
  additionalWorkspaceMembers: true,
  paidPlanBadge: false,
  accountRecovery: false,
  trustedContacts: false,
  filesInItems: false,
  filesInCapsules: false,
  monitoring: true,
  storageQuotas: true,
  auditLog: false,
  sso: false,
  scim: false,
} as const satisfies Record<PlanFeature, boolean>;

const PREMIUM_FEATURES = {
  ...FREE_FEATURES,
  paidPlanBadge: true,
  accountRecovery: true,
  trustedContacts: true,
  filesInItems: true,
  filesInCapsules: true,
  storageQuotas: true,
} as const satisfies Record<PlanFeature, boolean>;

const BUSINESS_FEATURES = {
  ...PREMIUM_FEATURES,
  capsuleAccessSettings: true,
  customWorkspaceRoles: true,
  customWorkspaceProfiles: true,
} as const satisfies Record<PlanFeature, boolean>;

/**
 * Source of truth for plan entitlements.
 * New catalog tiers or features = matrix cells only; call sites stay on {@link hasPlanFeature}.
 *
 * - FREE: capsules (text and item), shared vaults, additional members (within quota),
 *   password monitoring, and storage quotas on SaaS. No files in items or capsules on SaaS,
 *   no recovery / badge, no custom roles, profiles, or capsule access settings.
 *   Monitoring is a Core feature: it is granted on SaaS FREE and self-hosted FREE without
 *   optional modules or a license, and a license lapse does not soft-lock it.
 * - Self-hosted modules off → FREE matrix plus {@link SELF_HOSTED_FREE_EXTRA}
 *   (`filesInItems`, `filesInCapsules`) and {@link SELF_HOSTED_FREE_QUOTA_OVERRIDES},
 *   with `storageQuotas` forced off, for every stored `plan_tier`.
 *   Self-hosted modules on (license verified) → ENTERPRISE matrix and quotas, again for every stored
 *   `plan_tier`. A plugin-reported lapse may set {@link PlanEntitlementOptions.enterpriseLicenseLapsed}
 *   independently of verification; enterprise-module features then use
 *   {@link PlanFeatureAccess} `"lapsed"` (reads allowed, writes soft-locked). Storage ceilings stay
 *   off for every self-hosted tier.
 * - PREMIUM: FREE plus files in items and capsules, recovery, trusted contacts,
 *   and the paid badge.
 * - TEAM / ENTERPRISE: PREMIUM plus capsule access settings, custom roles, and custom profiles.
 *   ENTERPRISE member and shared-vault quotas are unlimited; attachment storage numbers stay on the catalog.
 *   `auditLog`, `sso`, and `scim` are ENTERPRISE-only (off on FREE / PREMIUM / TEAM).
 *   Self-hosted modules on resolve to the ENTERPRISE matrix when a verified license is present.
 */
export const PLAN_FEATURE_MATRIX: Record<PlanTier, Record<PlanFeature, boolean>> = {
  FREE: { ...FREE_FEATURES },
  PREMIUM: { ...PREMIUM_FEATURES },
  TEAM: { ...BUSINESS_FEATURES },
  ENTERPRISE: { ...BUSINESS_FEATURES, auditLog: true, sso: true, scim: true },
};

/**
 * Features kept on self-hosted FREE (modules off), while SaaS FREE stays on the catalog matrix.
 * Item attachments and capsule files stay PREMIUM+ on SaaS only.
 * Capsule text and item types stay available on every tier, including SaaS FREE.
 * Password monitoring is already on in the FREE matrix, so it needs no entry here.
 */
export const SELF_HOSTED_FREE_EXTRA: Readonly<Partial<Record<PlanFeature, boolean>>> = {
  filesInItems: true,
  filesInCapsules: true,
};

/** 5 GiB shared base and 5 GiB per active member (TEAM / ENTERPRISE on SaaS). */
const STORAGE_PER_MEMBER_MIB = 5 * 1024;

const NO_STORAGE_CEILING: WorkspaceStorageQuota = { baseMb: null, perMemberMb: 0 };

function fixedStorageQuota(baseMb: number): WorkspaceStorageQuota {
  return { baseMb, perMemberMb: 0 };
}

function perMemberStorageQuota(sharedAndPerMemberMb: number): WorkspaceStorageQuota {
  return { baseMb: sharedAndPerMemberMb, perMemberMb: sharedAndPerMemberMb };
}

/**
 * SaaS catalog quotas. Self-hosted FREE replaces member / shared-vault cells via
 * {@link SELF_HOSTED_FREE_QUOTA_OVERRIDES}. `maxAttachmentStorageMb` is not the enforced ceiling.
 * `storageQuota` is the encrypted-content ceiling; self-hosted replaces it with no ceiling
 * in {@link getPlanQuotaLimits}.
 * null = unlimited.
 */
export const PLAN_QUOTA_LIMITS: Record<PlanTier, PlanQuotaLimits> = {
  FREE: {
    maxAdditionalMembers: 3,
    maxSharedVaults: 1,
    maxAttachmentStorageMb: 0,
    storageQuota: fixedStorageQuota(100),
  },
  PREMIUM: {
    maxAdditionalMembers: 10,
    maxSharedVaults: 1,
    maxAttachmentStorageMb: 5 * 1024,
    storageQuota: fixedStorageQuota(5 * 1024),
  },
  TEAM: {
    maxAdditionalMembers: 25,
    maxSharedVaults: 5,
    maxAttachmentStorageMb: 100 * 1024,
    storageQuota: perMemberStorageQuota(STORAGE_PER_MEMBER_MIB),
  },
  ENTERPRISE: {
    maxAdditionalMembers: null,
    maxSharedVaults: null,
    maxAttachmentStorageMb: null,
    storageQuota: perMemberStorageQuota(STORAGE_PER_MEMBER_MIB),
  },
};

/**
 * Quota cells for self-hosted FREE (modules off). SaaS FREE keeps {@link PLAN_QUOTA_LIMITS}.FREE.
 * Attachment storage is intentionally not overridden here.
 */
export const SELF_HOSTED_FREE_QUOTA_OVERRIDES: Partial<PlanQuotaLimits> = {
  maxAdditionalMembers: 10,
  maxSharedVaults: 1,
};

const PLAN_TIER_SET: ReadonlySet<string> = new Set(PLAN_TIERS);

/**
 * Fail-closed: unknown strings behave as FREE.
 * Known catalog tiers normalize to themselves.
 * The retired FAMILY token normalizes to PREMIUM (see migration).
 */
export function normalizePlanTier(planTier: string | null | undefined): PlanTier {
  if (planTier === LEGACY_FAMILY_PLAN_TIER) {
    return "PREMIUM";
  }
  if (planTier && PLAN_TIER_SET.has(planTier)) {
    return planTier as PlanTier;
  }
  return "FREE";
}

export function isPlanTier(value: string): value is PlanTier {
  return PLAN_TIER_SET.has(value);
}

/**
 * Read a tier from stored data or an API field.
 * Catalog values pass through. The retired FAMILY token is read as PREMIUM.
 * Unknown values return null so callers can reject them.
 * Entitlement checks still fail closed through {@link normalizePlanTier}.
 */
export function readPlanTier(value: string | null | undefined): PlanTier | null {
  if (typeof value !== "string" || value.length === 0) {
    return null;
  }
  if (isPlanTier(value)) {
    return value;
  }
  const normalized = normalizePlanTier(value);
  return normalized === "FREE" ? null : normalized;
}

export function emptyPlanFeatureOverrides(): PlanFeatureOverrides {
  return {};
}

export function sanitizePlanFeatureOverrides(
  value: unknown,
): PlanFeatureOverrides {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const raw = value as Record<string, unknown>;
  const result: PlanFeatureOverrides = {};
  for (const feature of PLAN_FEATURES) {
    if (typeof raw[feature] === "boolean") {
      result[feature] = raw[feature];
    }
  }
  return result;
}

/**
 * True when the plugin/billing reported a license or subscription lapse (soft-lock).
 * Independent of {@link PlanEntitlementOptions.enterpriseModulesActive}: an expired
 * license may clear verification while still setting the lapse flag so reads stay
 * allowed and writes return {@link PLAN_LICENSE_LAPSED}.
 * Applies on both self-hosted and confirmed SaaS. Default unset → not lapsed.
 */
export function isPlanLicenseLapsed(
  options?: Pick<PlanEntitlementOptions, "enterpriseLicenseLapsed">,
): boolean {
  return options?.enterpriseLicenseLapsed === true;
}

/**
 * Self-hosted install whose plugin reported a license lapse (soft-lock).
 * Prefer {@link isPlanLicenseLapsed} for gates that also apply on SaaS.
 */
export function isSelfHostedEnterpriseLicenseLapsed(
  options?: Pick<
    PlanEntitlementOptions,
    "deploymentMode" | "enterpriseModulesActive" | "enterpriseLicenseLapsed"
  >,
): boolean {
  return options?.deploymentMode === "self_hosted" && isPlanLicenseLapsed(options);
}

/**
 * Effective catalog tier used for feature / quota checks.
 * Self-hosted modules off → FREE, for every stored `plan_tier`.
 * Self-hosted modules on → ENTERPRISE, for every stored `plan_tier`.
 * Self-hosted `enterpriseLicenseLapsed` → FREE (license signal, not `plan_tier`;
 * independent of whether modules are currently verified/active).
 * SaaS / omitted mode: workspace `plan_tier` (legacy FAMILY reads as PREMIUM),
 * including when a subscription has lapsed — quotas stay on that tier so excess
 * seats/vaults are not rejected with Free {@link PLAN_QUOTA_EXCEEDED}.
 */
export function resolveEntitlementPlanTier(
  workspacePlanTier: string | null | undefined,
  options?: Pick<
    PlanEntitlementOptions,
    "deploymentMode" | "enterpriseModulesActive" | "enterpriseLicenseLapsed"
  >,
): PlanTier {
  if (options?.deploymentMode === "self_hosted") {
    if (!options.enterpriseModulesActive || options.enterpriseLicenseLapsed === true) {
      return "FREE";
    }
    return "ENTERPRISE";
  }
  return normalizePlanTier(workspacePlanTier);
}

function featureGrantedOnTier(
  tier: PlanTier,
  feature: PlanFeature,
  deploymentMode: DeploymentMode | null | undefined,
): boolean {
  let base = PLAN_FEATURE_MATRIX[tier][feature];
  if (deploymentMode === "self_hosted" && tier === "FREE" && SELF_HOSTED_FREE_EXTRA[feature] === true) {
    base = true;
  }
  if (deploymentMode === "self_hosted" && tier === "FREE" && feature === "storageQuotas") {
    base = false;
  }
  return base;
}

/**
 * Granted, lapsed (paid feature / growth soft-lock after license or subscription lapse),
 * or unavailable. Custom overrides win over both the catalog and the lapsed state.
 * Lapse is {@link PlanEntitlementOptions.enterpriseLicenseLapsed}, never `plan_tier`.
 */
export function planFeatureAccess(
  planTier: string | null | undefined,
  feature: PlanFeature,
  options?: PlanEntitlementOptions,
): PlanFeatureAccess {
  const effectiveTier = resolveEntitlementPlanTier(planTier, options);
  const base = featureGrantedOnTier(effectiveTier, feature, options?.deploymentMode);
  if (options?.customOverride) {
    const overridden = options.featureOverrides?.[feature];
    if (typeof overridden === "boolean") {
      return overridden ? "granted" : "unavailable";
    }
  }
  const licenseLapsed = isPlanLicenseLapsed(options);
  const freeGranted = featureGrantedOnTier("FREE", feature, options?.deploymentMode);
  if (base) {
    // FREE still grants shared vaults / member seats, but a lapse soft-locks growth
    // (new vaults, invites, shared-vault item create/update).
    if (licenseLapsed && isLicenseGrowthFeature(feature)) {
      return "lapsed";
    }
    // Paid features stay readable after lapse; create/update soft-lock even when
    // catalog `plan_tier` still looks paid (SaaS) or modules were active (self-host).
    // Skip features the Free plan still grants on this deployment (e.g. self-host files).
    if (licenseLapsed && isSaasPaidFeature(feature) && !freeGranted) {
      return "lapsed";
    }
    return "granted";
  }
  if (
    licenseLapsed &&
    (isSaasPaidFeature(feature) || isEnterpriseModuleFeature(feature)) &&
    !freeGranted &&
    featureGrantedOnTier("ENTERPRISE", feature, options?.deploymentMode)
  ) {
    return "lapsed";
  }
  return "unavailable";
}

/**
 * True when the feature may be read or listed, including a lapsed enterprise module.
 * Writes use {@link planFeatureWriteDecision}.
 */
export function planFeatureReadable(
  planTier: string | null | undefined,
  feature: PlanFeature,
  options?: PlanEntitlementOptions,
): boolean {
  const access = planFeatureAccess(planTier, feature, options);
  return access === "granted" || access === "lapsed";
}

/**
 * Create and update gate.
 * Lapsed paid features / growth soft-locks return {@link PLAN_LICENSE_LAPSED} (402).
 * Features the plan never included return `PLAN_FEATURE_REQUIRED` (403).
 */
export function planFeatureWriteDecision(
  planTier: string | null | undefined,
  feature: PlanFeature,
  options?: PlanEntitlementOptions,
): PlanFeatureWriteDecision {
  const access = planFeatureAccess(planTier, feature, options);
  if (access === "granted") {
    return { allowed: true };
  }
  if (access === "lapsed") {
    return {
      allowed: false,
      code: PLAN_LICENSE_LAPSED,
      status: PLAN_LICENSE_LAPSED_STATUS,
      message: PLAN_LICENSE_LAPSED_MESSAGE,
    };
  }
  return {
    allowed: false,
    code: "PLAN_FEATURE_REQUIRED",
    status: 403,
    message: "this feature is not included in the current plan",
  };
}

/**
 * Resolve whether a plan grants a feature for create and update.
 * Lapsed enterprise modules are not granted ({@link planFeatureReadable} still allows read and delete).
 * When custom override is enabled, explicit featureOverrides win over the catalog matrix.
 * Self-hosted FREE also applies {@link SELF_HOSTED_FREE_EXTRA} and keeps `storageQuotas` off.
 */
export function hasPlanFeature(
  planTier: string | null | undefined,
  feature: PlanFeature,
  options?: PlanEntitlementOptions,
): boolean {
  return planFeatureAccess(planTier, feature, options) === "granted";
}

export function getPlanQuotaLimits(
  planTier: string | null | undefined,
  options?: Pick<
    PlanEntitlementOptions,
    "deploymentMode" | "enterpriseModulesActive" | "enterpriseLicenseLapsed"
  >,
): PlanQuotaLimits {
  const effectiveTier = resolveEntitlementPlanTier(planTier, options);
  const catalog =
    options?.deploymentMode === "self_hosted" && effectiveTier === "FREE"
      ? { ...PLAN_QUOTA_LIMITS[effectiveTier], ...SELF_HOSTED_FREE_QUOTA_OVERRIDES }
      : PLAN_QUOTA_LIMITS[effectiveTier];
  if (options?.deploymentMode === "self_hosted") {
    return {
      ...catalog,
      storageQuota: NO_STORAGE_CEILING,
    };
  }
  return catalog;
}

/** 1024-based mebibyte, matching the storage quota unit. */
export const STORAGE_QUOTA_BYTES_PER_MIB = 1024 * 1024;

/**
 * Resolved storage ceiling in MiB.
 * A missing or empty member list still counts the owner as one member.
 * null = no ceiling.
 */
export function resolveWorkspaceStorageLimitMb(
  quota: WorkspaceStorageQuota,
  activeMemberCount: number,
): number | null {
  if (quota.baseMb === null) {
    return null;
  }
  const members = Number.isFinite(activeMemberCount) ? Math.max(1, Math.floor(activeMemberCount)) : 1;
  return quota.baseMb + quota.perMemberMb * members;
}

/** Resolved storage ceiling in bytes. null = no ceiling. */
export function resolveWorkspaceStorageLimitBytes(
  quota: WorkspaceStorageQuota,
  activeMemberCount: number,
): number | null {
  const limitMb = resolveWorkspaceStorageLimitMb(quota, activeMemberCount);
  if (limitMb === null) {
    return null;
  }
  return limitMb * STORAGE_QUOTA_BYTES_PER_MIB;
}

/**
 * True when `usedBytes - replacedBytes + additionalBytes` is strictly above the ceiling.
 * A null ceiling never exceeds. Deletes (no additional bytes) do not exceed.
 */
export function storageWriteExceedsQuota(input: {
  limitBytes: number | null;
  usedBytes: number;
  additionalBytes: number;
  replacedBytes?: number;
}): boolean {
  if (input.limitBytes === null) {
    return false;
  }
  const used = Number.isFinite(input.usedBytes) ? Math.max(0, input.usedBytes) : 0;
  const additional = Number.isFinite(input.additionalBytes) ? Math.max(0, input.additionalBytes) : 0;
  const replaced = Number.isFinite(input.replacedBytes) ? Math.max(0, input.replacedBytes ?? 0) : 0;
  const projected = used - Math.min(used, replaced) + additional;
  return projected > input.limitBytes;
}

/** All feature flags for a tier (after optional custom overrides). */
export function resolvePlanFeatures(
  planTier: string | null | undefined,
  options?: PlanEntitlementOptions,
): Record<PlanFeature, boolean> {
  const out = {} as Record<PlanFeature, boolean>;
  for (const feature of PLAN_FEATURES) {
    out[feature] = hasPlanFeature(planTier, feature, options);
  }
  return out;
}

/** Build entitlement options from a workspace-shaped record. */
export function planEntitlementOptionsFromWorkspace(workspace: {
  planCustomOverride?: boolean | null;
  planFeatureOverrides?: PlanFeatureOverrides | null;
}): PlanEntitlementOptions {
  return {
    customOverride: Boolean(workspace.planCustomOverride),
    featureOverrides: workspace.planFeatureOverrides ?? {},
  };
}

/**
 * Catalog rank for upgrade-only plan changes (higher = more capable).
 * FREE < PREMIUM < TEAM < ENTERPRISE.
 */
export const PLAN_TIER_RANK: Record<PlanTier, number> = {
  FREE: 0,
  PREMIUM: 1,
  TEAM: 2,
  ENTERPRISE: 3,
};

export type PlanCatalogGroup = "personal" | "business";

/** Personal SaaS cards (shown only when multi-workspace / SaaS UI is enabled). */
export const PLAN_CATALOG_PERSONAL: readonly PlanTier[] = ["FREE", "PREMIUM"] as const;

/** Business cards (Team + Enterprise). Free stays on the personal tab only. */
export const PLAN_CATALOG_BUSINESS: readonly PlanTier[] = ["TEAM", "ENTERPRISE"] as const;

export function planCatalogGroupForTier(planTier: string | null | undefined): PlanCatalogGroup {
  const tier = normalizePlanTier(planTier);
  return tier === "TEAM" || tier === "ENTERPRISE" ? "business" : "personal";
}

export function planTiersForCatalogGroup(group: PlanCatalogGroup): readonly PlanTier[] {
  return group === "business" ? PLAN_CATALOG_BUSINESS : PLAN_CATALOG_PERSONAL;
}

export function comparePlanTiers(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  return PLAN_TIER_RANK[normalizePlanTier(a)] - PLAN_TIER_RANK[normalizePlanTier(b)];
}

/** True when `target` is strictly above `current` on the catalog ladder. */
export function canRequestPlanUpgrade(
  current: string | null | undefined,
  target: string | null | undefined,
): boolean {
  return comparePlanTiers(target, current) > 0;
}
