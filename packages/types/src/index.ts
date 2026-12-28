export type { EntityId, UUID } from "./entity-id.js";
export {
  canReclaimSoleTrustedDevice,
  isLegacyHexFingerprint,
} from "./device-reclaim.js";
export type { SoleTrustedReclaimInput } from "./device-reclaim.js";
export {
  ENTITY_ID_RE,
  MAX_ENTITY_ID,
  assertEntityId,
  entityIdFromDb,
  generateEntityId,
  isEntityId,
} from "./entity-id.js";
import type { EntityId } from "./entity-id.js";
import type { EncryptedBlobDto, HybridSignatureEnvelopeDto } from "./crypto-wire.js";
import type { PlanFeatureOverrides, PlanTier } from "./plan-features.js";
import type { WorkspaceBuiltInRoleDto } from "./workspace-roles.js";
import type { WorkspaceCapsulePolicies } from "./workspace-capsule-policies.js";
import type { WorkspaceCapsulePoliciesDto } from "./workspace-capsule-policies.js";
export type {
  EncryptedBlobDto,
  HybridSignatureEnvelopeDto,
  HybridSignatureEnvelopeV1Dto,
  HybridSignatureEnvelopeV2Dto,
} from "./crypto-wire.js";

export type {
  DeploymentMode,
  LicenseExpiryBannerThreshold,
  PlanCatalogGroup,
  PlanCustomOverride,
  PlanEntitlementOptions,
  PlanFeature,
  PlanFeatureAccess,
  PlanFeatureOverrides,
  PlanFeatureWriteDecision,
  PlanQuotaLimits,
  PlanTier,
  WorkspaceStorageQuota,
  WorkspaceStorageQuotaStatus,
} from "./plan-features.js";
export {
  PLAN_CATALOG_BUSINESS,
  PLAN_CATALOG_PERSONAL,
  ENTERPRISE_MODULE_FEATURES,
  LICENSE_GROWTH_FEATURES,
  SAAS_PAID_FEATURES,
  PLAN_FEATURES,
  PLAN_FEATURE_MATRIX,
  PLAN_LICENSE_LAPSED,
  PLAN_LICENSE_LAPSED_MESSAGE,
  PLAN_LICENSE_LAPSED_STATUS,
  PLAN_QUOTA_EXCEEDED,
  PLAN_QUOTA_LIMITS,
  PLAN_TIER_RANK,
  PLAN_TIERS,
  SELF_HOSTED_FREE_EXTRA,
  SELF_HOSTED_FREE_QUOTA_OVERRIDES,
  STORAGE_QUOTA_BYTES_PER_MIB,
  canRequestPlanUpgrade,
  comparePlanTiers,
  emptyPlanFeatureOverrides,
  getPlanQuotaLimits,
  hasPlanFeature,
  isEnterpriseModuleFeature,
  isLicenseGrowthFeature,
  isPlanLicenseLapsed,
  isSaasPaidFeature,
  isSelfHostedEnterpriseLicenseLapsed,
  licenseExpiryDaysRemaining,
  planFeatureAccess,
  planFeatureReadable,
  planFeatureWriteDecision,
  resolveLicenseExpiryBannerThreshold,
  resolveWorkspaceStorageLimitBytes,
  resolveWorkspaceStorageLimitMb,
  utcCalendarDayMs,
  storageWriteExceedsQuota,
  isPlanTier,
  normalizePlanTier,
  planCatalogGroupForTier,
  planEntitlementOptionsFromWorkspace,
  planTiersForCatalogGroup,
  readPlanTier,
  resolveEntitlementPlanTier,
  resolvePlanFeatures,
  sanitizePlanFeatureOverrides,
} from "./plan-features.js";

export type {
  EnterpriseLicenseReleaseFields,
  PublicEnterpriseLicenseKey,
  PublicEnterpriseLicenseResponse,
} from "./enterprise-license.js";
export {
  PUBLIC_ENTERPRISE_LICENSE_KEYS,
  buildPublicEnterpriseLicenseResponse,
  normalizeEnterpriseLicenseReleaseFields,
} from "./enterprise-license.js";

export type {
  AccountRecoveryEntitlements,
  AccountRecoveryWorkspaceLike,
  TrustedDeviceGateItem,
} from "./account-recovery-entitlements.js";
export {
  canEnableTrustedDevicesRecovery,
  MIN_TRUSTED_CONTACTS_CONFIRMED,
  MIN_TRUSTED_DEVICES_FOR_RECOVERY,
  resolveAccountRecoveryEntitlements,
} from "./account-recovery-entitlements.js";

export type {
  AccountSecurityColorBand,
  AccountSecurityFactorId,
  AccountSecurityLevel,
  AccountSecurityRecommendation,
  AccountSecurityRecommendationId,
  AccountSecurityRecommendationTarget,
  AccountSecurityScoreInput,
  AccountSecurityScoreResult,
} from "./account-security-score.js";
export {
  ACCOUNT_SECURITY_BACKUP_CODES_LOW_THRESHOLD,
  ACCOUNT_SECURITY_EXPORT_FRESH_DAYS,
  ACCOUNT_SECURITY_EXPORT_STALE_DAYS,
  ACCOUNT_SECURITY_FACTOR_WEIGHTS,
  ACCOUNT_SECURITY_MASTER_PASSWORD_MAX_AGE_DAYS,
  ACCOUNT_SECURITY_MAX_RECOMMENDATIONS,
  ACCOUNT_SECURITY_VAULT_CLIPBOARD_MAX_SECONDS,
  ACCOUNT_SECURITY_VAULT_IDLE_MAX_SECONDS,
  computeAccountSecurityScore,
} from "./account-security-score.js";

export {
  MASTER_PASSWORD_POLICY_VERSION,
  MIN_MASTER_PASSWORD_LENGTH,
  isCurrentMasterPasswordPolicyVersion,
  masterPasswordMeetsNewPasswordPolicy,
  masterPasswordUtf8Length,
  masterPasswordUtf8MeetsNewPasswordPolicy,
  readShortMasterPasswordHintDismissed,
  shortMasterPasswordHintDismissedStorageKey,
  shouldSuggestLongerMasterPassword,
  writeShortMasterPasswordHintDismissed,
} from "./master-password-policy.js";

export interface User {
  id: EntityId;
  email: string;
  publicKey: string;
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_DELETED_ITEMS_RETENTION_DAYS = 30 as const;

export {
  DEFAULT_ALLOWED_FILE_EXTENSIONS,
  DEFAULT_MAX_FILE_SIZE_MB,
  MAX_MAX_FILE_SIZE_MB,
  MIN_MAX_FILE_SIZE_MB,
  formatMaxFileSizeMb,
  maxFileSizeBytesFromMb,
  normalizeAllowedFileExtensions,
  normalizeFileExtensionTag,
  normalizeMaxFileSizeMbInput,
  parseMaxFileSizeMbFromInput,
  clampMaxFileSizeMb,
  resolveMaxFileSizeMbFromInput,
} from "./workspace-file-upload.js";
export {
  OFFLINE_BUNDLE_MAX_APPLY_BODY_BYTES,
  OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES,
  OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES,
  OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES,
  OFFLINE_BUNDLE_NGINX_CLIENT_MAX_BODY_SIZE_MB,
  OFFLINE_BUNDLE_NGINX_AIRGAP_CLIENT_MAX_BODY_SIZE_MB,
  isOfflineUploadTooLarge,
  isOfflineArchiveUploadTooLarge,
} from "./offline-bundle-limits.js";

export interface Workspace {
  id: EntityId;
  name: string;
  ownerId: EntityId;
  planTier: PlanTier;
  /**
   * When true, {@link planFeatureOverrides} selectively replace catalog matrix cells
   * (“by request” / custom commercial plan). Catalog {@link planTier} stays for display/billing.
   */
  planCustomOverride: boolean;
  /** Sparse feature overrides applied only when {@link planCustomOverride} is true. */
  planFeatureOverrides: PlanFeatureOverrides;
  /** Days before soft-deleted vault items are permanently purged from the server. */
  deletedItemsRetentionDays: number;
  /** Lowercase extensions allowed for item file uploads; empty means any extension. */
  allowedFileExtensions: string[];
  /** Maximum item file upload size in megabytes. */
  maxFileSizeMb: number;
  /** When false, users cannot add file fields or upload files in items. */
  filesInItemsEnabled: boolean;
  /** Workspace-level capsule admin policies. */
  capsulePolicies: WorkspaceCapsulePolicies;
  /** Hex tile color when no custom logo is set. */
  tileColor?: string | null;
  /** Vault storing the encrypted workspace logo attachment. */
  logoVaultId?: string | null;
  /** Encrypted logo attachment id. */
  logoAttachmentId?: string | null;
  /**
   * Workspace-key version of the encrypted logo ciphertext.
   * Null when the workspace still uses a legacy vault attachment (or has no logo).
   */
  logoKeyVersion?: number | null;
  /** ISO timestamp of the encrypted logo write. */
  logoUpdatedAt?: string | null;
  /** Key version of the encrypted client-settings blob. */
  clientSettingsKeyVersion?: number | null;
  /** Base64 workspace-key ciphertext of client-side settings (tile color). */
  clientSettingsCiphertext?: string | null;
  /**
   * When set, a plan-change / license purchase request email was already sent for this workspace.
   * ISO timestamp string from the API.
   */
  planChangeRequestSentAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Vault {
  id: EntityId;
  workspaceId: EntityId;
  name: string;
  /** Short description shown in settings lists. */
  description: string;
  /** Unicode emoji used as vault icon in UI. */
  icon: string;
  isPersonal: boolean;
  ownerId?: EntityId | null;
  /** Vault crypto profile floor; never decreases (server-enforced). */
  cryptoVersion: number;
  /** Members with vault access (membership + profile); omitted on some endpoints. */
  memberCount?: number;
  createdAt: string;
  updatedAt: string;
}

export { DEFAULT_PERSONAL_VAULT_NAME } from "./vault-defaults.js";

/** `POST /workspaces/:workspaceId/vaults` request body. */
export interface VaultCreateRequestDto {
  name: string;
  description?: string;
  icon?: string;
  /** Opaque event payload for `VAULT_CREATE` (client-encrypted). */
  encryptedPayload: EncryptedBlobDto;
  signature?: HybridSignatureEnvelopeDto;
  baseVersion?: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
  members: VaultCreateMemberDto[];
}

export interface VaultCreateMemberDto {
  userId: EntityId;
  /** Content access profile; omit / null = no access (should not appear in create members). */
  profileId: EntityId;
  encryptedVaultKey: EncryptedBlobDto;
  /** Vault share-manager role; default `member`, creator typically `owner`. */
  role?: string;
}

/** `PATCH /vaults/:vaultId` request body. */
export interface VaultUpdateRequestDto {
  name?: string;
  description?: string;
  icon?: string;
}

/** Actor reference for member audit trails (inviter / role changer). */
export interface WorkspaceMemberActorRefDto {
  userId: EntityId;
  email: string;
  firstName: string | null;
  lastName: string | null;
}

export type WorkspaceMemberStatus = "active" | "pending" | "pending_delivery";

/** Whether the invitation email has been handed to outbound mail. */
export type WorkspaceInvitationDeliveryStatus = "pending" | "sent";

/** How the invitee receives the invitation. */
export type WorkspaceInvitationDeliveryMethod = "email" | "link";

/** `GET /workspaces/:workspaceId/members` member or pending-invite row. */
export interface WorkspaceMemberDto {
  /** Null for pending invitations (no user yet). */
  userId: EntityId | null;
  /** Empty string for link-only pending invitations (no email bound). */
  email: string;
  firstName: string | null;
  lastName: string | null;
  /** Empty string for pending invitations. */
  publicKey: string;
  publicPqKey: string | null;
  /** Dedicated X25519 identity public key (base64); null until published. */
  publicX25519Key?: string | null;
  /** Ed25519 attestation over userId + publicX25519Key (base64); null until published. */
  publicX25519KeySignature?: string | null;
  roleId: EntityId | null;
  /** Built-in role key when system role (`owner` | `admin` | `user`), else null. */
  roleBuiltinKey: string | null;
  roleName: string | null;
  status: WorkspaceMemberStatus;
  invitationId: EntityId | null;
  /** Present for pending invitations; null for active members. */
  deliveryMethod?: WorkspaceInvitationDeliveryMethod | null;
  invitedAt: string | null;
  invitedBy: WorkspaceMemberActorRefDto | null;
  roleChangedAt: string | null;
  roleChangedBy: WorkspaceMemberActorRefDto | null;
  joinedAt: string | null;
  lastLoginAt: string | null;
}

export type WorkspaceMembersPermissionCellDto = {
  get: 0 | 1 | 2;
  post: 0 | 1;
  put: 0 | 1 | 2;
  delete: 0 | 1 | 2;
};

/** `GET /workspaces/:workspaceId/members` success body. */
export interface WorkspaceMembersListResponseDto {
  workspaceId: EntityId;
  members: WorkspaceMemberDto[];
  actorPermissions: {
    members: WorkspaceMembersPermissionCellDto;
  };
}

/** Public display row for activity labels (any workspace member may read). */
export interface WorkspaceMemberDirectoryEntryDto {
  userId: EntityId;
  email: string;
  firstName: string | null;
  lastName: string | null;
}

/** `GET /workspaces/:workspaceId/member-directory` success body. */
export interface WorkspaceMemberDirectoryResponseDto {
  workspaceId: EntityId;
  members: WorkspaceMemberDirectoryEntryDto[];
}

/** Permission cell shared by role matrix and actor permissions APIs. */
export type WorkspacePermissionScopeLevel = 0 | 1 | 2;
export type WorkspacePermissionPostLevel = 0 | 1;

export type WorkspacePermissionResourceId =
  | "settings"
  | "settings_mail"
  | "settings_items"
  | "settings_capsules"
  | "roles"
  | "profiles"
  | "members"
  | "vaults"
  | "billing";

export type WorkspaceResourcePermissionDto = {
  get: WorkspacePermissionScopeLevel;
  post: WorkspacePermissionPostLevel;
  put: WorkspacePermissionScopeLevel;
  delete: WorkspacePermissionScopeLevel;
};

export type WorkspacePermissionsMatrixDto = Record<
  WorkspacePermissionResourceId,
  WorkspaceResourcePermissionDto
>;

/** `GET /workspaces/:workspaceId/me/permissions` success body. */
export interface WorkspaceMePermissionsResponseDto {
  workspaceId: EntityId;
  permissions: WorkspacePermissionsMatrixDto;
}

export function permissionAllowsGet(level: WorkspacePermissionScopeLevel): boolean {
  return level >= 1;
}

export function permissionAllowsPost(level: WorkspacePermissionPostLevel): boolean {
  return level >= 1;
}

export function permissionAllowsAll(level: WorkspacePermissionScopeLevel): boolean {
  return level === 1;
}

export function permissionAllowsMutate(level: WorkspacePermissionScopeLevel): boolean {
  return level >= 1;
}

export function permissionAllowsObject(
  level: WorkspacePermissionScopeLevel,
  isOwn: boolean,
): boolean {
  if (level === 1) {
    return true;
  }
  if (level === 2) {
    return isOwn;
  }
  return false;
}

export const WORKSPACE_PERMISSION_RESOURCE_IDS: readonly WorkspacePermissionResourceId[] = [
  "settings",
  "settings_mail",
  "settings_items",
  "settings_capsules",
  "roles",
  "profiles",
  "members",
  "vaults",
  "billing",
] as const;

const EMPTY_PERMISSION_CELL: WorkspaceResourcePermissionDto = {
  get: 0,
  post: 0,
  put: 0,
  delete: 0,
};

function inheritSettingsNestedCell(
  settings: WorkspaceResourcePermissionDto,
): WorkspaceResourcePermissionDto {
  return {
    get: settings.get >= 1 ? 1 : 0,
    post: 0,
    put: settings.put >= 1 ? 1 : 0,
    delete: 0,
  };
}

/**
 * Fills missing permission resources. Legacy matrices without
 * `settings_items` / `settings_capsules` / `settings_mail` inherit those cells from `settings`.
 */
export function normalizeWorkspacePermissionsMatrix(
  input: Partial<WorkspacePermissionsMatrixDto> | WorkspacePermissionsMatrixDto | null | undefined,
): WorkspacePermissionsMatrixDto {
  const normalized = {
    settings: { ...EMPTY_PERMISSION_CELL },
    settings_items: { ...EMPTY_PERMISSION_CELL },
    settings_capsules: { ...EMPTY_PERMISSION_CELL },
    settings_mail: { ...EMPTY_PERMISSION_CELL },
    roles: { ...EMPTY_PERMISSION_CELL },
    profiles: { ...EMPTY_PERMISSION_CELL },
    members: { ...EMPTY_PERMISSION_CELL },
    vaults: { ...EMPTY_PERMISSION_CELL },
    billing: { ...EMPTY_PERMISSION_CELL },
  } satisfies WorkspacePermissionsMatrixDto;

  if (!input || typeof input !== "object") {
    return normalized;
  }

  for (const resource of WORKSPACE_PERMISSION_RESOURCE_IDS) {
    const cell = input[resource];
    if (!cell || typeof cell !== "object") {
      continue;
    }
    normalized[resource] = {
      get: cell.get,
      post: cell.post,
      put: cell.put,
      delete: cell.delete,
    };
  }

  if (!input.settings_items) {
    normalized.settings_items = inheritSettingsNestedCell(normalized.settings);
  }
  if (!input.settings_capsules) {
    normalized.settings_capsules = inheritSettingsNestedCell(normalized.settings);
  }
  if (!input.settings_mail) {
    normalized.settings_mail = inheritSettingsNestedCell(normalized.settings);
  }

  return normalized;
}

/** `GET /invitations/:token` success body (public). */
export interface InvitationPreviewDto {
  status: "pending" | "expired" | "revoked" | "accepted";
  /** Null for link-only invitations (no email bound). */
  email: string | null;
  deliveryMethod: WorkspaceInvitationDeliveryMethod;
  workspaceName: string;
  inviterDisplayName: string;
  expiresAt: string;
}

/** `POST /invitations/:token/accept` success body. */
export interface InvitationAcceptResponseDto {
  workspaceId: EntityId;
  vaultId: EntityId;
}

/** One staged shared-vault grant waiting for a hybrid VaultKey wrap. */
export interface PendingVaultWrapDto {
  userId: EntityId;
  vaultId: EntityId;
  profileId: EntityId;
  publicKey: string;
  publicPqKey: string | null;
  /** Dedicated X25519 identity public key (base64); null until published. */
  publicX25519Key?: string | null;
  /** Ed25519 attestation over userId + publicX25519Key (base64); null until published. */
  publicX25519KeySignature?: string | null;
}

/**
 * Staged grant that cannot be wrapped because the recipient public key is invalid.
 * Returned so the client can notify the admin (wraps list omits these rows).
 */
export interface PendingVaultWrapSkippedDto {
  userId: EntityId;
  vaultId: EntityId;
  profileId: EntityId;
}

/** `GET /workspaces/:workspaceId/pending-vault-wraps` success body. */
export interface PendingVaultWrapsResponseDto {
  workspaceId: EntityId;
  wraps: PendingVaultWrapDto[];
  /** Recipients skipped server-side due to invalid Ed25519 / ML-KEM public keys. */
  skippedInvalidKeyRecipients: PendingVaultWrapSkippedDto[];
}

/** `POST /workspaces/:workspaceId/invitations` body. */
export interface WorkspaceInvitationsCreateRequestDto {
  invitations: Array<{
    /**
     * Required when `deliveryMethod` is `email` (default).
     * Must be omitted for `deliveryMethod: "link"`.
     */
    email?: string;
    roleId: EntityId;
    /** Defaults to `email`. Link invites return `inviteUrl` once and do not require mail. */
    deliveryMethod?: WorkspaceInvitationDeliveryMethod;
  }>;
}

/** `POST /workspaces/:workspaceId/invitations` success body. */
export interface WorkspaceInvitationsCreateResponseDto {
  workspaceId: EntityId;
  created: Array<{
    invitationId: EntityId;
    email: string | null;
    roleId: EntityId;
    deliveryMethod: WorkspaceInvitationDeliveryMethod;
    /** Present for link invites; returned once (token is stored hashed only). */
    inviteUrl?: string;
    /** Present for link invites. */
    expiresAt?: string;
  }>;
  /** `pending` when outbound mail is inactive for any email invite; otherwise `sent`. */
  deliveryStatus: WorkspaceInvitationDeliveryStatus;
}

/** `POST /workspaces/:workspaceId/invitations/:invitationId/resend` success body. */
export interface WorkspaceInvitationResendResponseDto {
  workspaceId: EntityId;
  invitationId: EntityId;
  deliveryStatus: WorkspaceInvitationDeliveryStatus;
}

/** `POST /workspaces/:workspaceId/invitations/:invitationId/copy-link` success body. */
export interface WorkspaceInvitationCopyLinkResponseDto {
  workspaceId: EntityId;
  invitationId: EntityId;
  /** Fresh single-use accept URL; returned once (token is stored hashed only). */
  inviteUrl: string;
  expiresAt: string;
}

/** `PATCH /workspaces/:workspaceId/members/:userId` body. */
export interface WorkspaceMemberUpdateRequestDto {
  roleId: EntityId;
}

/** `PATCH /workspaces/:workspaceId/invitations/:invitationId` body. */
export interface WorkspaceInvitationUpdateRequestDto {
  roleId: EntityId;
}

/** One shared vault access row for a workspace member. */
export interface MemberVaultAccessEntryDto {
  vaultId: EntityId;
  name: string;
  icon: string;
  description: string;
  profileId: EntityId | null;
}

/** `GET /workspaces/:workspaceId/members/:userId/vault-access` success body. */
export interface MemberVaultAccessResponseDto {
  workspaceId: EntityId;
  userId: EntityId;
  vaults: MemberVaultAccessEntryDto[];
}

/** `GET /workspaces/:workspaceId/invitations/:invitationId/vault-access` success body. */
export interface InvitationVaultAccessResponseDto {
  workspaceId: EntityId;
  invitationId: EntityId;
  vaults: MemberVaultAccessEntryDto[];
}

/** `PUT /workspaces/:workspaceId/invitations/:invitationId/vault-access` body. */
export interface InvitationVaultAccessUpdateRequestDto {
  changes: Array<{
    vaultId: EntityId;
    profileId: EntityId | null;
  }>;
}

/**
 * `PUT /workspaces/:workspaceId/members/:userId/vault-access` —
 * apply access changes across shared vaults for one member.
 */
export interface MemberVaultAccessUpdateRequestDto {
  changes: Array<{
    vaultId: EntityId;
    /** Null revokes access; non-null sets/grants profile. */
    profileId: EntityId | null;
    /** Required when granting access to a vault the member did not have. */
    encryptedVaultKey?: EncryptedBlobDto;
    /** Required when revoking: re-wrapped keys for remaining recipients on that vault. */
    rotatedVaultKeys?: VaultRotatedKeyDto[];
    encryptedPayload?: EncryptedBlobDto;
    signature?: HybridSignatureEnvelopeDto;
    baseVersion?: number;
    idempotencyKey?: string;
    clientCreatedAt?: string;
  }>;
}

/** Access assignment for one workspace member on a vault. */
export interface VaultAccessMemberDto {
  userId: EntityId;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: string | null;
  profileId: EntityId | null;
  publicKey: string;
  publicPqKey: string | null;
  /** Dedicated X25519 identity public key (base64); null until published. */
  publicX25519Key?: string | null;
  /** Ed25519 attestation over userId + publicX25519Key (base64); null until published. */
  publicX25519KeySignature?: string | null;
}

/** Staged access for a pending workspace invitation on a vault. */
export interface VaultAccessInvitationDto {
  invitationId: EntityId;
  /** Empty string for link-only invitations. */
  email: string;
  deliveryMethod?: WorkspaceInvitationDeliveryMethod;
  role: string | null;
  profileId: EntityId | null;
}

/** `GET /vaults/:vaultId/access` success body. */
export interface VaultAccessResponseDto {
  vaultId: EntityId;
  members: VaultAccessMemberDto[];
  invitations: VaultAccessInvitationDto[];
  /** Current vault event-log head (`MAX(events.version)`). Used as `baseVersion` for revokes. */
  latestVersion?: number;
}

/**
 * `PUT /vaults/:vaultId/access` — batch apply access changes on Save.
 * Grants require `encryptedVaultKey`. Revokes require full `rotatedVaultKeys` for remaining recipients.
 */
export interface VaultAccessUpdateRequestDto {
  grants: Array<{
    userId: EntityId;
    profileId: EntityId;
    encryptedVaultKey: EncryptedBlobDto;
    role?: string;
  }>;
  /** Profile-only updates for users who already have a vault key wrap. */
  profileUpdates: Array<{
    userId: EntityId;
    profileId: EntityId;
  }>;
  revokes: Array<{
    userId: EntityId;
  }>;
  /**
   * Staged profile assignments for pending invitations (no crypto wraps).
   * `profileId: null` clears the staged assignment.
   */
  invitationUpdates?: Array<{
    invitationId: EntityId;
    profileId: EntityId | null;
  }>;
  /** Required when `revokes` is non-empty: re-wrapped keys for all remaining active recipients. */
  rotatedVaultKeys?: VaultRotatedKeyDto[];
  /** Required when revoking; optional for profile/invitation-only updates. */
  encryptedPayload?: EncryptedBlobDto;
  signature?: HybridSignatureEnvelopeDto;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
}

export interface Item {
  id: EntityId;
  vaultId: EntityId;
  encryptedData: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export {
  ITEM_PLAINTEXT_SCHEMA_VERSION,
  type ItemPlaintextV1,
} from "./item-plaintext-v1.js";

import type { ItemFaviconSource, ItemPlaintextV2 } from "./item-schema/types.js";
export type {
  FieldValueV2,
  FieldValueTotp,
  ItemFieldV2,
  ItemSectionV2,
  TotpAlgorithm,
  UrlAutofillScope,
} from "./item-schema/types.js";
export type { ItemPlaintextV2, ItemFaviconSource };
export {
  ITEM_PLAINTEXT_SCHEMA_VERSION_V1,
  ITEM_PLAINTEXT_SCHEMA_VERSION_V2,
  ITEM_PLAINTEXT_SCHEMA_VERSION_LATEST,
  ITEM_CATEGORY_LOGIN,
  ITEM_CATEGORY_SECURE_NOTE,
  ITEM_CATEGORY_CREDIT_CARD,
  createPresetItemPlaintextV2,
  parseAndNormalizeItemPlaintextUtf8,
  migrateItemPlaintextV1ToV2,
  validateItemPlaintextV2,
  normalizeItemPlaintextV2,
  normalizeFieldValue,
  parseUrlAutofillScope,
  createItemDeleteTombstoneV2,
  createItemPurgeTombstoneV2,
  listCategoryIds,
  getCategoryDefinition,
  getFieldTypeDefinition,
  listRegisteredFieldTypes,
  ITEM_CATEGORY_DEFINITIONS,
} from "./item-schema/index.js";

export type {
  FolderPlaintextV1,
  FolderPlaintextV2,
  ItemFolderAssignPlaintextV1,
  ItemFolderAssignPlaintextV2,
  ItemFavoriteSetPlaintextV2,
} from "./folder-schema/types.js";
export {
  FOLDER_PLAINTEXT_SCHEMA_VERSION,
  FOLDER_PLAINTEXT_SCHEMA_VERSION_V2,
  ITEM_FOLDER_ASSIGN_SCHEMA_VERSION,
  ITEM_FOLDER_ASSIGN_SCHEMA_VERSION_V2,
  ITEM_FAVORITE_SET_SCHEMA_VERSION_V2,
  parseFolderPlaintextUtf8,
  parseFolderPlaintextV2Utf8,
  parseItemFolderAssignPlaintextUtf8,
  parseItemFolderAssignPlaintextV2Utf8,
  parseItemFavoriteSetPlaintextV2Utf8,
  createFolderDeleteTombstoneV1,
  createFolderDeleteTombstoneV2,
} from "./folder-schema/index.js";

export interface Device {
  id: EntityId;
  userId: EntityId;
  deviceName: string;
  devicePublicKey: string;
  createdAt: string;
  lastSeenAt?: string | null;
}

export type CryptoRolloutMode = "strict" | "compat";

export interface ClientCryptoCapabilities {
  /** Client can process hybrid ECC+PQ envelopes and key transport for crypto v2 writes. */
  pqDevice: boolean;
  /** Client has PQ identity material available for strict write paths. */
  pqIdentity: boolean;
}

export function isClientPqCapable(
  capabilities: Partial<ClientCryptoCapabilities> | undefined,
): boolean {
  return capabilities?.pqDevice === true && capabilities?.pqIdentity === true;
}

export interface Session {
  id: EntityId;
  userId: EntityId;
  deviceId?: EntityId | null;
  expiresAt: string;
  createdAt: string;
}

export const EVENT_TYPES = [
  "ITEM_CREATE",
  "ITEM_UPDATE",
  "ITEM_DELETE",
  "ITEM_PURGE",
  "FOLDER_CREATE",
  "FOLDER_UPDATE",
  "FOLDER_DELETE",
  "ITEM_FOLDER_ASSIGN",
  "ITEM_FAVORITE_SET",
  "VAULT_CREATE",
  "VAULT_SHARE",
  "VAULT_KEY_ROTATION",
  "DEVICE_ADD",
  "DEVICE_REMOVE",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export type EventPayloadEncoding = "base64";

export type SyncConflictCode = "VERSION_MISMATCH" | "EVENT_GAP";

export interface EventActor {
  userId: EntityId;
  deviceId?: EntityId | null;
}

export interface SyncEvent {
  id: EntityId;
  workspaceId: EntityId;
  vaultId: EntityId;
  eventType: EventType;
  actor: EventActor;
  payloadCiphertext: string;
  payloadEncoding: EventPayloadEncoding;
  payloadSchemaVersion: number;
  idempotencyKey: EntityId;
  baseVersion: number;
  version: number;
  createdAt: string;
  clientCreatedAt?: string | null;
}

export type EventLogEntry = SyncEvent;

export interface FetchEventsQuery {
  vaultId: EntityId;
  afterVersion: number;
  limit?: number;
}

export interface FetchEventsResult {
  vaultId: EntityId;
  events: SyncEvent[];
  latestVersion: number;
  hasMore: boolean;
}

export interface AppendEventRequest {
  vaultId: EntityId;
  eventType: EventType;
  payloadCiphertext: string;
  payloadEncoding: EventPayloadEncoding;
  payloadSchemaVersion: number;
  idempotencyKey: EntityId;
  baseVersion: number;
  clientCreatedAt?: string | null;
}

export interface AppendEventResult {
  event: SyncEvent;
  latestVersion: number;
}

export interface SyncConflictErrorDetails {
  code: SyncConflictCode;
  vaultId: EntityId;
  expectedBaseVersion: number;
  latestVersion: number;
}

/**
 * JSON body returned by Core API on non-2xx responses (`services/api`).
 *
 * Common `error` values for crypto policy: `CRYPTO_PROFILE_NOT_ALLOWED` (env allowlist),
 * `CRYPTO_DOWNGRADE_NOT_ALLOWED` (vault event stream would move to a weaker profile),
 * `CRYPTO_CAPABILITY_REQUIRED` (strict rollout mode requires PQ-capable user/device).
 */
export interface CoreApiErrorBody {
  error: string;
  message: string;
  requestId: string;
  details?: Record<string, unknown>;
}

export { assertCryptoVersionNotBelowFloor } from "./crypto-anti-downgrade.js";
export type {
  WorkspaceBuiltInRoleDto,
  WorkspaceBuiltInRoleId,
  WorkspaceBuiltInRolesListResponseDto,
  WorkspaceCustomRoleRemnantDto,
  WorkspaceRoleListItemDto,
  WorkspaceRolesListResponseDto,
  WorkspaceRoleSummary,
} from "./workspace-roles.js";
export type {
  ProfileCategoriesPermissionRule,
  ProfileDatetimeMode,
  ProfileDatetimePermissionRule,
  ProfileEntriesResourcePermissions,
  ProfileFieldsPermissionRule,
  ProfileFixedRuleKind,
  ProfileFunctionActionId,
  ProfileFunctionsPermissionRule,
  ProfilePermissionRule,
  ProfilePermissionScope,
  ProfilePermissions,
  ProfilePermitsContext,
  ProfileResourcePostPermission,
  ProfileResourceScopePermission,
  ProfileScopeRuleKind,
  MeVaultProfileEntryDto,
  MeVaultProfilesResponseDto,
  WorkspaceBuiltInProfileDto,
  WorkspaceBuiltInProfileId,
  WorkspaceBuiltInProfilesListResponseDto,
  WorkspaceCustomProfileRemnantDto,
  WorkspaceProfileListItemDto,
  WorkspaceProfilesListResponseDto,
  WorkspaceProfileSummary,
} from "./workspace-profiles.js";
export {
  PROFILE_DATETIME_MODES,
  PROFILE_FIXED_RULE_KINDS,
  PROFILE_FUNCTION_ACTION_IDS,
  PROFILE_PERMISSION_SCOPES,
  PROFILE_RESOURCE_PERMISSION_ALL,
  PROFILE_RESOURCE_PERMISSION_NONE,
  PROFILE_RESOURCE_PERMISSION_OWN,
  PROFILE_SCOPE_RULE_KINDS,
  createEmptyProfilePermissions,
  createFullAccessProfilePermissions,
  createSimpleProfilePermissions,
  ensureProfilePermissions,
  getBuiltInProfilePermissions,
  getProfileEntries,
  profileAllowsCategory,
  profileAllowsDatetime,
  profileAllowsEntriesArchive,
  profileAllowsEntriesDelete,
  profileAllowsEntriesGet,
  profileAllowsEntriesPost,
  profileAllowsEntriesPut,
  profileAllowsFieldType,
  profileAllowsFunction,
  profileAllowsItemView,
} from "./workspace-profiles.js";

/** @deprecated Use {@link CoreApiErrorBody}; the wire field is `error`, not `code`. */
export type ApiError = CoreApiErrorBody;

/** `POST /auth/email/start` and `POST /auth/email/resend` success body. */
export interface EmailAuthStartResponse {
  challengeId: string;
  expiresAt: string;
  resendAvailableAt: string;
  /**
   * When true (self-hosted empty catalog with exclusive claim), skip OTP and open
   * registration with `authStateId`. Omitted on saas, after any user exists, or when
   * another first-run claim is already held (normal email OTP).
   */
  bootstrapRequired?: boolean;
  /**
   * When true, a valid one-time workspace invite authorized registration without
   * an emailed code. The invite is consumed during `register/complete`.
   */
  inviteRegistration?: boolean;
  authStateId?: string;
  nextStep?: "registration";
  /**
   * False when this server accepts a master-password login proof instead of an
   * emailed code (self-hosted and outbound mail is not deliverable). True on
   * SaaS and whenever mail can be delivered. No other mail configuration is exposed.
   */
  emailDeliverable?: boolean;
}

/** Optional fields on `POST /auth/email/start` for invite-link registration. */
export interface EmailAuthStartRequestDto {
  email: string;
  locale?: string;
  /** Raw workspace invite token from `/invite/:token`. Never log this value. */
  inviteToken?: string;
}

/** `POST /auth/login/master-password` request. The master password is not sent. */
export interface MasterPasswordLoginRequestDto {
  email: string;
  /** Standard base64 of the 32-byte login key. */
  loginKey: string;
}

/** `POST /auth/email/confirm` success body. */
export interface EmailAuthConfirmResponse {
  authStateId: string;
  userExists: boolean;
  nextStep: "registration" | "device_check" | "two_factor";
}

/** `POST /auth/session/bootstrap` and `POST /auth/two-factor/verify` success (snake_case on wire). */
export interface AccessTokenResponseDto {
  access_token: string;
  expires_at: string;
  user_id: EntityId;
  token_type: "Bearer";
}

/** `POST /auth/extension/code` — short-lived PKCE auth code for browser extension session handoff. */
export interface ExtensionAuthCodeIssueRequestDto {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method?: "S256";
}

export interface ExtensionAuthCodeIssueResponseDto {
  code: string;
  expires_at: string;
  expires_in: number;
}

/** `POST /auth/extension/token` — exchange auth_code + PKCE verifier for Bearer session. */
export interface ExtensionAuthTokenRequestDto {
  client_id: string;
  redirect_uri: string;
  code: string;
  code_verifier: string;
}

/** `GET /auth/two-factor/status` success body. */
export interface TwoFactorStatusResponseDto {
  enabled: boolean;
  backupCodesRemaining: number;
  /** ISO-8601 timestamp of the latest backup-code batch, or null if none. */
  backupCodesGeneratedAt: string | null;
  /**
   * ISO-8601 timestamp of the latest backup-codes copy/PDF download ack,
   * or null if never exported (factor B for account security score).
   */
  backupCodesExportedAt: string | null;
  /**
   * Whether the client may offer TOTP/2FA enrollment UI for this account.
   * Default `true`. A server plugin may set this to `false` (UI signal only;
   * enroll endpoints remain server-enforced). Older servers omit the field —
   * clients should treat missing as allowed when the response succeeds.
   * This route requires a trusted bound device; clients should request it only
   * after bind-session / trusted register and fail closed (hide enrollment UI)
   * on AUTH_REQUIRED or other status errors.
   */
  enrollmentAllowed?: boolean;
}

/** Account-level recovery entitlements (always includes recovery key). */
export interface AccountRecoveryEntitlementsDto {
  recoveryKey: true;
  trustedDevices: boolean;
  trustedContacts: boolean;
}

export interface AccountRecoveryKeyMetaDto {
  enrolled: boolean;
  createdAt: string | null;
  rotatedAt: string | null;
  /** When the user last copied or downloaded the key (null = never). */
  exportedAt: string | null;
}

export interface AccountRecoverySettingsDto {
  keyEnabled: boolean;
  devicesEnabled: boolean;
  contactsEnabled: boolean;
}

export type TrustedContactStatusDto = "pending" | "confirmed";

export interface TrustedContactDto {
  id: EntityId;
  email: string;
  /** Linked Okkey user id when the invite was accepted (confirmed contacts). */
  contactUserId?: EntityId | null;
  status: TrustedContactStatusDto;
  createdAt: string;
  confirmedAt: string | null;
}

export interface TrustedContactInviteDto {
  id: EntityId;
  ownerEmail: string;
  ownerFirstName?: string | null;
  ownerLastName?: string | null;
  createdAt: string;
}

/**
 * Accounts where the current user is a confirmed trusted contact
 * (other owners listed you for recovery help).
 */
export interface TrustedContactMembershipDto {
  id: EntityId;
  ownerEmail: string;
  ownerFirstName?: string | null;
  ownerLastName?: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

/** `GET /account/recovery` aggregate status. */
export interface AccountRecoveryStatusResponseDto {
  entitlements: AccountRecoveryEntitlementsDto;
  settings: AccountRecoverySettingsDto;
  key: AccountRecoveryKeyMetaDto;
  contacts: TrustedContactDto[];
  confirmedContactCount: number;
  minConfirmedContacts: number;
  pendingInvites: TrustedContactInviteDto[];
  /** Confirmed rows where the current user is someone else's trusted contact. */
  servingAsContact: TrustedContactMembershipDto[];
}

/** `PATCH /account/recovery/settings` request. */
export interface AccountRecoverySettingsUpdateRequestDto {
  keyEnabled?: boolean;
  devicesEnabled?: boolean;
  contactsEnabled?: boolean;
}

/** `POST /account/recovery/key/enroll` and rotate request. */
export interface AccountRecoveryKeyEnrollRequestDto {
  encryptedBlob: EncryptedBlobDto;
  /**
   * Base64 Ed25519 verifying key derived from the recovery secret.
   * The server stores this public key only. It cannot sign or unwrap the vault key.
   */
  possessionPublicKey?: string;
}

/** `POST /account/recovery/key/prove` request. Empty object asks for a challenge. */
export interface AccountRecoveryKeyProveRequestDto {
  challenge?: string;
  signature?: string;
}

/** Challenge signature accepted. No ciphertext. */
export interface AccountRecoveryKeyProvedResponseDto {
  proved: true;
}

/** Server-issued single-use challenge bound to this session and device. */
export interface AccountRecoveryKeyProveChallengeResponseDto {
  proved: false;
  challenge: string;
  deviceId: string;
  expiresAt: string;
}

export type AccountRecoveryKeyProveResponseDto =
  | AccountRecoveryKeyProvedResponseDto
  | AccountRecoveryKeyProveChallengeResponseDto;

export interface AccountRecoveryKeyEnrollResponseDto {
  key: AccountRecoveryKeyMetaDto;
  settings: AccountRecoverySettingsDto;
}

/** `GET /account/recovery/key/wrap` — client unwraps locally with the recovery secret. */
export interface AccountRecoveryKeyWrapResponseDto {
  encryptedBlob: EncryptedBlobDto;
}

/**
 * Invite trusted contact(s). Accepts the single-email DTO or an invite-members-style
 * batch (`invitations` / `emails`) so the multi-row recovery form stays aligned.
 */
export interface TrustedContactInviteRequestDto {
  email?: string;
  emails?: string[];
  invitations?: Array<{ email?: string }>;
  /**
   * Inviter UI locale (same pattern as auth email codes).
   * Used when the recipient has no saved `users.locale`.
   */
  locale?: string;
}

export interface TrustedContactInviteResponseDto {
  /** First invited contact (single-email clients). */
  contact: TrustedContactDto;
  /** All contacts created in this request (batch / multi-row). */
  contacts: TrustedContactDto[];
}

/** `POST /auth/two-factor/totp/enroll/start` success body. */
export interface TotpEnrollStartResponseDto {
  enrollmentId: string;
  secretBase32: string;
  otpauthUri: string;
  periodSeconds: number;
  digits: number;
  algorithm: "SHA1";
}

/** `POST /auth/two-factor/totp/enroll/confirm` request. */
export interface TotpEnrollConfirmRequestDto {
  enrollmentId: string;
  code: string;
}

/** `POST /auth/two-factor/backup-codes/regenerate` request. */
export interface BackupCodesRegenerateRequestDto {
  totpCode: string;
}

/** `POST /auth/two-factor/disable` request (provide totpCode xor backupCode). */
export interface TwoFactorDisableRequestDto {
  totpCode?: string;
  backupCode?: string;
}

/** Plaintext backup codes returned once after enroll / regenerate. */
export interface BackupCodesPlaintextResponseDto {
  backupCodes: string[];
}

/** First-factor login method identifiers. */
export type PrimaryLoginMethod = "email" | "passkey" | "hardware_key";

export type WebAuthnAuthenticatorAttachment = "platform" | "cross-platform";

/** Public credential row in login-methods settings. */
export interface WebAuthnCredentialPublicDto {
  id: EntityId;
  name: string;
  created_at: string;
  last_used_at: string | null;
  /** True when this credential stores a PRF wrap of share B. */
  has_share_wrap: boolean;
}

/** `GET /account/login-methods` and mutating login-method responses. */
export interface AccountLoginMethodsResponseDto {
  primary: PrimaryLoginMethod;
  email: string;
  passkeys: WebAuthnCredentialPublicDto[];
  hardware_keys: WebAuthnCredentialPublicDto[];
}

/** `PATCH /account/login-methods/primary` request. */
export interface AccountLoginMethodsPrimaryPatchDto {
  primary: PrimaryLoginMethod;
}

/** `POST /account/webauthn/register/options` request. */
export interface WebAuthnRegisterOptionsRequestDto {
  attachment: WebAuthnAuthenticatorAttachment;
}

/** `POST /account/webauthn/register/options` and login options success. */
export interface WebAuthnCeremonyOptionsResponseDto {
  challengeId: string;
  options: Record<string, unknown>;
}

/** `POST /account/webauthn/register/verify` request. */
export interface WebAuthnRegisterVerifyRequestDto {
  challengeId: string;
  response: Record<string, unknown>;
  name?: string;
}

/** `POST /auth/login/discover` request. */
export interface AuthLoginDiscoverRequestDto {
  email: string;
}

/** `POST /auth/login/discover` success. */
export interface AuthLoginDiscoverResponseDto {
  primary: PrimaryLoginMethod;
  methods: PrimaryLoginMethod[];
}

/** `POST /auth/webauthn/login/options` request. */
export interface WebAuthnLoginOptionsRequestDto {
  email?: string;
  attachment?: WebAuthnAuthenticatorAttachment;
}

/** `POST /auth/webauthn/login/verify` request. */
export interface WebAuthnLoginVerifyRequestDto {
  challengeId: string;
  response: Record<string, unknown>;
}

/** `POST /auth/webauthn/login/verify` success (same shape as email confirm for existing users). */
export interface WebAuthnLoginVerifyResponseDto {
  authStateId: string;
  userExists: true;
  nextStep: "device_check" | "two_factor";
}

/** `POST /account/webauthn/credentials/:credentialId/share-wrap/options` success. */
export interface PasskeyShareWrapOptionsResponseDto {
  challengeId: string;
  options: Record<string, unknown>;
  prf_salt: string;
  credential_id: string;
}

/** `POST /account/webauthn/credentials/:credentialId/share-wrap/verify` request. */
export interface PasskeyShareWrapVerifyRequestDto {
  challengeId: string;
  response: Record<string, unknown>;
  share_wrap: string;
}

/** `POST /account/webauthn/credentials/:credentialId/share-wrap/verify` success. */
export interface PasskeyShareWrapVerifyResponseDto {
  credential_id: string;
  has_share_wrap: true;
}

export interface PasskeyShareWrapCredentialDto {
  credential_id: string;
  share_wrap: string;
  share_wrap_salt: string;
  share_wrap_version: number;
}

/** `POST /devices/:deviceId/passkey-approval/options` success. */
export interface PasskeyApprovalOptionsResponseDto {
  challengeId: string;
  options: Record<string, unknown>;
  prf_salt: string;
  credentials: PasskeyShareWrapCredentialDto[];
  /** Pending device wrap public keys. The client re-wraps raw share B for these keys. */
  share_wrap_ed25519_public_key: string | null;
  share_wrap_pq_public_key: string | null;
  /** Base64 dedicated X25519 wrap public key when the pending share frame is v2. */
  share_wrap_x25519_public_key?: string | null;
}

/** Max length for a WebAuthn credential display name. */
export const WEBAUTHN_CREDENTIAL_NAME_MAX_LEN = 64;

/** `PATCH /account/webauthn/credentials/:credentialId` request. */
export interface WebAuthnCredentialRenameRequestDto {
  name: string;
}

/** `POST /devices/:deviceId/passkey-approval/verify` request. */
export interface PasskeyApprovalVerifyRequestDto {
  challengeId: string;
  response: Record<string, unknown>;
  device_share: string;
}

/** `POST /devices/:deviceId/passkey-approval/verify` success. */
export interface PasskeyApprovalVerifyResponseDto {
  device_id: string;
  status: "trusted";
}

/** How long an extension passkey handoff stays usable. The extension poll uses the same window. */
export const PASSKEY_HANDOFF_TTL_MS = 180_000;

/** 32 random bytes, base64url, no padding. */
export function isPasskeyHandoffRequestId(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

export type PasskeyHandoffStatus = "pending" | "confirmed" | "rejected" | "expired";

/** Create and status responses for an extension passkey handoff. */
export interface PasskeyHandoffResponseDto {
  request_id: string;
  status: PasskeyHandoffStatus;
  expires_at: string;
}

/** One event as returned by sync HTTP API (opaque base64 payload). */
export interface SyncEventWireDto {
  id: EntityId;
  vaultId: EntityId;
  actorId: EntityId | null;
  eventType: string;
  encryptedBlob: EncryptedBlobDto;
  signature?: HybridSignatureEnvelopeDto;
  idempotencyKey: EntityId | null;
  clientCreatedAt: string | null;
  /**
   * Server-side item id for ITEM_* events (retention + client integrity checks).
   * Clients must ignore ITEM_* events whose decrypted plaintext.itemId differs.
   */
  referencedItemId?: EntityId | null;
  /**
   * Server-persisted soft-delete hint for ITEM_* events.
   * Clients must apply plaintext `deleted` on ITEM_UPDATE only when this is true
   * (or when unset on legacy events). `false` means the update is not a soft-delete.
   */
  itemSoftDeleted?: boolean | null;
  version: number;
  createdAt: string;
}

/** `GET /vaults/:vaultId/events` success body. */
export interface SyncEventsListResponseDto {
  vaultId: EntityId;
  afterVersion: number;
  events: SyncEventWireDto[];
  /** Highest version in this response, or `afterVersion` when `events` is empty. */
  latestVersion: number;
  /**
   * When false, this page is the full remainder after `afterVersion`.
   * Clients must not issue another GET just to observe an empty page.
   */
  hasMore: boolean;
}

/** Workspace personal metadata event on the wire. */
export interface WorkspacePersonalEventWireDto {
  id: EntityId;
  workspaceId: EntityId;
  actorId: EntityId;
  eventType: string;
  encryptedBlob: EncryptedBlobDto;
  idempotencyKey: EntityId | null;
  clientCreatedAt: string | null;
  version: number;
  createdAt: string;
}

/** `GET /workspaces/:workspaceId/personal-events` success body. */
export interface WorkspacePersonalEventsListResponseDto {
  workspaceId: EntityId;
  userId: EntityId;
  afterVersion: number;
  events: WorkspacePersonalEventWireDto[];
  /** Highest version in this response, or `afterVersion` when `events` is empty. */
  latestVersion: number;
  /**
   * When false, this page is the full remainder after `afterVersion`.
   * Clients must not issue another GET just to observe an empty page.
   */
  hasMore: boolean;
}

/** `POST /vaults/:vaultId/events` request body. */
export interface SyncAppendEventRequestDto {
  eventType: string;
  encryptedBlob: EncryptedBlobDto;
  /** Required for integrity-critical event types (`VAULT_SHARE`, `VAULT_KEY_ROTATION`). */
  signature?: HybridSignatureEnvelopeDto;
  baseVersion: number;
  /** Required for `ITEM_CREATE`; optional for other types. Must be EntityId when set. */
  idempotencyKey?: string;
  clientCreatedAt?: string;
  /** Opaque item id for server-side retention purge (never decrypted by server). */
  referencedItemId?: EntityId;
  /** Soft-delete hint for `ITEM_*` events; server uses this for retention indexing only. */
  itemSoftDeleted?: boolean;
  /** Epoch ms when item was soft-deleted; required when `itemSoftDeleted` is true. */
  itemDeletedAtMs?: number;
}

/**
 * Max events accepted by `POST /vaults/:vaultId/events/batch`.
 * 300 imported records become 3 HTTP requests at this size.
 */
export const SYNC_EVENTS_BATCH_MAX = 100;

/** `POST /vaults/:vaultId/events/batch` request body. */
export interface SyncAppendEventsBatchRequestDto {
  events: SyncAppendEventRequestDto[];
}

/** `POST /vaults/:vaultId/events/batch` success body. */
export interface SyncAppendEventsBatchResponseDto {
  vaultId: EntityId;
  events: SyncEventWireDto[];
  latestVersion: number;
}

export type SmtpTlsMode = "none" | "starttls" | "tls";

/** `GET /workspaces/:workspaceId/server-mail-settings`. The SMTP password is never included. */
export interface ServerMailSettingsResponseDto {
  smtp_host: string;
  /** Null when cleared in the database. */
  smtp_port: number | null;
  /** Null when cleared in the database. */
  smtp_tls_mode: SmtpTlsMode | null;
  smtp_username: string;
  email_from: string;
  public_app_url: string;
  /**
   * True when a decryptable SMTP password is stored in the database.
   * False when none is stored, or a stored password cannot be decrypted.
   */
  password_set: boolean;
  /**
   * True when a stored SMTP password exists but cannot be decrypted with the current server secret.
   * False when no password is stored or decryption succeeds.
   */
  password_unreadable: boolean;
  /** True when SMTP passed a test send and is used for outbound mail / OTP. */
  smtp_active: boolean;
  smtp_verified_at: string | null;
}

/**
 * `PATCH /workspaces/:workspaceId/server-mail-settings` — save form and mark SMTP inactive.
 * Empty strings clear that field in the database.
 */
export interface ServerMailSettingsUpdateRequestDto {
  smtp_host?: string;
  smtp_port?: number | null;
  smtp_tls_mode?: SmtpTlsMode | null;
  smtp_username?: string;
  email_from?: string;
  public_app_url?: string;
  /** Empty or omitted keeps the stored password. */
  password?: string;
  /** Drop the stored password. */
  clear_password?: boolean;
}

/**
 * `POST /workspaces/:workspaceId/server-mail-settings/test-email` —
 * on success persists the body and marks SMTP active.
 */
export interface ServerMailTestEmailRequestDto extends ServerMailSettingsUpdateRequestDto {
  /** Test message recipient. Empty or omitted sends to the signed-in user's email. */
  recipient_email?: string;
}

/** Successful test-email response includes the saved settings. */
export type ServerMailTestEmailResponseDto = ServerMailSettingsResponseDto;

/** `GET /workspaces/:workspaceId/settings` success body. */
export interface WorkspaceSettingsResponseDto {
  name: string;
  deleted_items_retention_days: number;
  allowed_file_extensions: string[];
  max_file_size_mb: number;
  files_in_items_enabled: boolean;
  capsule_policies: WorkspaceCapsulePoliciesDto;
  tile_color: string | null;
  logo_vault_id: string | null;
  logo_attachment_id: string | null;
  logo_key_version?: number | null;
  logo_updated_at?: string | null;
  client_settings_key_version?: number | null;
  client_settings_ciphertext?: string | null;
}

/** One member's wrapped copy of a workspace key. The server never sees the raw key. */
export interface WorkspaceKeyWrapDto {
  user_id: string;
  encrypted_workspace_key: EncryptedBlobDto;
}

/** `GET /workspaces/:workspaceId/workspace-key` — only the caller's wraps. */
export interface WorkspaceKeyStateDto {
  current_version: number | null;
  wraps: Array<{
    key_version: number;
    encrypted_workspace_key: EncryptedBlobDto;
  }>;
}

/** `POST /workspaces/:workspaceId/workspace-key` — publish version 1 for every active member. */
export interface WorkspaceKeyPublishRequestDto {
  wraps: WorkspaceKeyWrapDto[];
}

/** `POST /workspaces/:workspaceId/workspace-key/wraps` — wrap the current version for one member. */
export interface WorkspaceKeyGrantWrapRequestDto {
  user_id: string;
  encrypted_workspace_key: EncryptedBlobDto;
}

/**
 * `PUT /workspaces/:workspaceId/workspace-key/wraps/self` — replace the caller's
 * wrap of the current version (lazy X25519 upgrade). Same key_version.
 */
export interface WorkspaceKeyReplaceOwnWrapRequestDto {
  encrypted_workspace_key: EncryptedBlobDto;
}

/**
 * Sent with member removal when a workspace key exists.
 * Wraps of version current+1 for every remaining member, and none for the removed member.
 */
export interface WorkspaceKeyRotationDto {
  wraps: WorkspaceKeyWrapDto[];
}

/** `GET /workspaces/:workspaceId/client-settings` */
export interface WorkspaceClientSettingsResponseDto {
  key_version: number | null;
  ciphertext: string | null;
}

/** `PUT /workspaces/:workspaceId/client-settings` */
export interface WorkspaceClientSettingsUpdateRequestDto {
  ciphertext: string;
  /** Display cache for locked clients. The ciphertext is the canonical client setting. */
  tile_color?: string | null;
}

/** `PUT /workspaces/:workspaceId/logo` success body. */
export interface WorkspaceLogoPutResponseDto {
  key_version: number;
  ciphertext_bytes: number;
  etag: string;
  logo_updated_at: string;
  logo_vault_id: null;
  logo_attachment_id: null;
}

/** `PATCH /workspaces/:workspaceId/settings` request body. */
export interface WorkspaceSettingsUpdateRequestDto {
  name?: string;
  deleted_items_retention_days?: number;
  allowed_file_extensions?: string[];
  max_file_size_mb?: number;
  files_in_items_enabled?: boolean;
  capsule_policies?: Partial<WorkspaceCapsulePoliciesDto>;
  tile_color?: string | null;
  logo_vault_id?: string | null;
  logo_attachment_id?: string | null;
}

/** `DELETE /workspaces/:workspaceId/settings` request body. */
export interface WorkspaceDeleteRequestDto {
  confirmation_name: string;
}

/** `POST /workspaces/:workspaceId/plan-change-requests` request body. */
export interface WorkspacePlanChangeRequestDto {
  /** Catalog tier the operator wants to upgrade to (must be above current). */
  requested_plan_tier: PlanTier;
  /** Contact email for sales follow-up (defaults to account email when omitted). */
  contact_email: string;
  /** UI locale (`en` | `ru`); server may also use account locale. */
  locale: string;
  /**
   * Billing region ISO 3166-1 alpha-2 hint from the client (browser detect).
   * Server prefers the account billing region when set.
   */
  region: string | null;
  /**
   * Expected workspace member / seat count from the license request form (integer ≥ 1).
   * Required for self-hosted license purchase requests; SaaS may omit (server counts members).
   */
  workspace_member_count?: number;
}

/** `POST /workspaces/:workspaceId/plan-change-requests` success body. */
export interface WorkspacePlanChangeRequestResponseDto {
  submitted: true;
}

/** `GET /workspaces/:workspaceId/plan-change-requests` status body. */
export interface WorkspacePlanChangeRequestStatusDto {
  submitted: boolean;
  /** ISO timestamp when the request email was sent; null if never submitted. */
  sent_at: string | null;
  /**
   * True when the API can deliver the sales/license request email via a real
   * transport (`smtp` | `ses` | `http-api` with valid config). False for
   * `EMAIL_PROVIDER=logger` or incomplete provider config — clients should
   * open `mailto:` instead of the in-app form.
   */
  sales_email_deliverable: boolean;
  /** Sales inbox for mailto fallback (`OKKEY_SALES_EMAIL`; default `hello@okkey.io`). */
  sales_email: string;
}

/** @deprecated Use WorkspaceBuiltInRoleDto */
export type WorkspaceRoleDto = WorkspaceBuiltInRoleDto;

/** `GET /vaults/:vaultId/key` success body. */
export interface VaultKeyGetResponseDto {
  encryptedVaultKey: EncryptedBlobDto;
  /** Caller's Ed25519 verifying key (base64); for lazy wrap upgrades. */
  publicKey?: string;
  /** Caller's ML-KEM-768 encapsulation key (base64). */
  publicPqKey?: string | null;
  /** Caller's dedicated X25519 identity public key (base64); null until published. */
  publicX25519Key?: string | null;
  /** Ed25519 attestation over userId + publicX25519Key (base64). */
  publicX25519KeySignature?: string | null;
}

/** `PUT /vaults/:vaultId/key` — replace the caller's own vault key wrap (lazy upgrade). */
export interface VaultKeyReplaceRequestDto {
  encryptedVaultKey: EncryptedBlobDto;
}

export interface VaultShareMemberDto {
  userId: EntityId;
  email: string;
  /** Ed25519 public key (base64). */
  publicKey: string;
  /** ML-KEM-768 encapsulation key (base64); null for legacy users. */
  publicPqKey: string | null;
  /** Dedicated X25519 identity public key (base64); null until published. */
  publicX25519Key?: string | null;
  /** Ed25519 attestation over userId + publicX25519Key (base64); null until published. */
  publicX25519KeySignature?: string | null;
  role: string | null;
  encryptedVaultKey: EncryptedBlobDto | null;
}

/** `GET /vaults/:vaultId/shares` success body. */
export interface VaultSharesListResponseDto {
  vaultId: EntityId;
  members: VaultShareMemberDto[];
}

/** `POST /vaults/:vaultId/shares` request body. */
export interface VaultShareUpsertRequestDto {
  recipientUserId: EntityId;
  /**
   * Recipient wrapped vault key.
   * Hybrid-by-default contract (every `DEPLOY_ENV`) expects:
   * - `crypto_version >= 2`
   * - `meta.key_wrap_scheme = "hybrid_ecc_pq_v1"`
   */
  encryptedVaultKey: EncryptedBlobDto;
  encryptedPayload: EncryptedBlobDto;
  /** Required. */
  signature?: HybridSignatureEnvelopeDto;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
  role?: string;
}

export interface VaultRotatedKeyDto {
  userId: EntityId;
  /** Same hybrid-by-default constraints as `VaultShareUpsertRequestDto.encryptedVaultKey`. */
  encryptedVaultKey: EncryptedBlobDto;
}

/** `POST /vaults/:vaultId/shares/revoke` request body. */
export interface VaultShareRevokeRequestDto {
  recipientUserId: EntityId;
  rotatedVaultKeys: VaultRotatedKeyDto[];
  encryptedPayload: EncryptedBlobDto;
  /** Required. */
  signature?: HybridSignatureEnvelopeDto;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
}

/**
 * `POST /vaults/:vaultId/key/rotate` request body.
 * Used for security incident and manual rotation triggers.
 * Client must supply freshly re-wrapped vault keys for ALL active recipients.
 */
export interface VaultKeyRotateRequestDto {
  rotatedVaultKeys: VaultRotatedKeyDto[];
  encryptedPayload: EncryptedBlobDto;
  /** Required. */
  signature?: HybridSignatureEnvelopeDto;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
  reason?: "security_incident" | "manual";
}

/**
 * `PATCH /vaults/:vaultId/shares/:userId` request body.
 * Updates a member's role and atomically rotates the vault key.
 * Client must supply freshly re-wrapped vault keys for ALL active recipients.
 */
export interface VaultMemberRoleUpdateRequestDto {
  newRole: string;
  rotatedVaultKeys: VaultRotatedKeyDto[];
  encryptedPayload: EncryptedBlobDto;
  /** Required. */
  signature?: HybridSignatureEnvelopeDto;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
}

export * from "./capsules.js";
export * from "./workspace-capsule-policies.js";
export * from "./monitoring-card-settings.js";

/** Optional nested metadata (same semantics as `POST /devices/register`). */
export interface RegisterCompleteMetadataDto {
  platform?: string;
  os_name?: string;
  os_version?: string;
  app_version?: string;
  client_type?: string;
  user_agent?: string;
  crypto_capable?: boolean;
  /**
   * When true on `POST /devices/register`, rebind the sole trusted device to this
   * fingerprint and public key and keep its stored device share.
   * Accepted only when that device has a legacy hex fingerprint, its client type
   * is compatible with this request, the caller's session is bound to it, and
   * `previous_device_id` plus `previous_device_fingerprint` match the stored row.
   */
  reclaim_sole_trusted?: boolean;
  /**
   * Id of the trusted device to rebind. Required when `reclaim_sole_trusted` is true.
   * Metadata wins over the top-level field when both are set.
   */
  previous_device_id?: string;
  /**
   * Stored fingerprint of the trusted device to rebind. Required when
   * `reclaim_sole_trusted` is true. Metadata wins over the top-level field.
   */
  previous_device_fingerprint?: string;
  /**
   * When true on `POST /devices/register` after account recovery: become sole trusted
   * device with the provided device_share and revoke other trusted devices.
   */
  claim_after_recovery?: boolean;
  /**
   * When true on `POST /devices/register` before recovery-key proof: if this
   * fingerprint is already trusted, insert a pending device for the new public
   * key and bind the unbound session to that pending device only.
   */
  recovery_pending?: boolean;
}

/** `POST /devices/register` request body (snake_case on wire). */
export interface DeviceRegisterRequestDto {
  device_public_key: string;
  device_share: string;
  device_fingerprint: string;
  device_name: string;
  /** Base64 32-byte X25519 public key for a single approval. Sent with the ML-KEM key. */
  one_time_x25519_public_key?: string;
  /** Base64 ML-KEM-768 encapsulation key (1184 bytes) for a single approval. */
  one_time_mlkem_public_key?: string;
  platform?: string;
  os_name?: string;
  os_version?: string;
  app_version?: string;
  client_type?: string;
  user_agent?: string;
  /**
   * UI locale (`en` | `ru`), same pattern as auth email codes.
   * Prefer this over `Accept-Language` — browsers forbid overriding that header from fetch.
   */
  locale?: string;
  /**
   * Id of the trusted device to rebind. Required when `reclaim_sole_trusted` is true.
   * Ignored when metadata contains `previous_device_id`.
   */
  previous_device_id?: string;
  /**
   * Stored fingerprint of the trusted device to rebind. Required when
   * `reclaim_sole_trusted` is true. Ignored when metadata contains the field.
   */
  previous_device_fingerprint?: string;
  metadata?: RegisterCompleteMetadataDto;
}

/** `POST /devices/:deviceId/bind-challenge` success body. */
export interface DeviceBindChallengeResponseDto {
  challenge_id: string;
  /** Base64 of the exact bytes the device private key must sign. */
  challenge: string;
  expires_at: string;
}

/** `POST /devices/:deviceId/bind-session` request body. */
export interface DeviceBindSessionRequestDto {
  challenge_id: string;
  /**
   * Base64 Ed25519 signature of `challenge` by the registered device signing key.
   * Required unless `share_proof` and `new_device_public_key` are both set.
   */
  signature?: string;
  /**
   * Base64 Ed25519 signature of `challenge` by the device share-wrap private key.
   * Used when a signing key is missing: proves wrap-key possession and installs
   * `new_device_public_key`. Not a digest of stored `device_share` bytes.
   */
  share_proof?: string;
  /** Base64 32-byte Ed25519 public key installed when `share_proof` succeeds. */
  new_device_public_key?: string;
  device_name?: string;
  platform?: string;
  os_name?: string;
  os_version?: string;
  app_version?: string;
  client_type?: string;
  user_agent?: string;
}

/**
 * `POST /devices/:deviceId/request-key-rebind` — replace lost signing keys and
 * demote the device to pending for approval by another trusted device.
 */
export interface DeviceKeyRebindRequestDto {
  device_public_key: string;
  device_share: string;
  device_fingerprint?: string;
  device_name?: string;
  platform?: string;
  os_name?: string;
  os_version?: string;
  app_version?: string;
  client_type?: string;
  user_agent?: string;
  locale?: string;
}

/** `POST /devices/register` success body (snake_case on wire). */
export interface DeviceRegisterResponseDto {
  device_id: EntityId;
  status: "trusted" | "pending_approval" | "blocked";
  /** Present when status is `blocked`; null means permanently blocked. */
  blocked_until?: string | null;
  /**
   * One-time credential for this pending request. Not a session.
   * Present only when status is `pending_approval`.
   */
  approval_status_token?: string;
  approval_status_expires_at?: string;
}

/** `GET /devices/:deviceId/approval-status` — pending, approved, rejected, or blocked. */
export interface DeviceApprovalStatusResponseDto {
  device_id: EntityId;
  status: "pending" | "approved" | "rejected" | "blocked";
  blocked_until?: string | null;
  expires_at: string;
}

/** `POST /devices/:deviceId/approval-retry` after a rejection. Rotates the credential. */
export interface DeviceApprovalRetryResponseDto {
  device_id: EntityId;
  status: "pending_approval";
  approval_status_token: string;
  approval_status_expires_at: string;
}

/** `POST /devices/:deviceId/reject` success body. */
export interface DeviceRejectResponseDto {
  device_id: EntityId;
  status: "revoked";
}

/** Timed / permanent block durations for pending device dismissal. */
export type DeviceBlockDuration = "1h" | "1d" | "forever";

/** `POST /devices/:deviceId/block` request body. */
export interface DeviceBlockRequestDto {
  duration: DeviceBlockDuration;
  reason?: string;
}

/** `POST /devices/:deviceId/block` success body. */
export interface DeviceBlockResponseDto {
  device_id: EntityId;
  status: "blocked";
  blocked_until: string | null;
}

/** `POST /devices/:deviceId/unblock` request body. */
export interface DeviceUnblockRequestDto {
  /** When true, device becomes trusted immediately (no new approval request). */
  trust?: boolean;
}

/** `POST /devices/:deviceId/unblock` success body. */
export interface DeviceUnblockResponseDto {
  device_id: EntityId;
  status: "trusted" | "revoked";
}

/** Single device row for `GET /devices` (snake_case on wire). */
export interface DeviceListItemDto {
  device_id: EntityId;
  device_name: string;
  device_fingerprint: string;
  status: "trusted" | "pending_approval" | "blocked";
  platform: string;
  os_name: string;
  os_version: string;
  app_version: string;
  client_type: string;
  user_agent?: string;
  ip_address: string;
  country: string | null;
  city: string | null;
  created_at: string;
  last_seen_at: string | null;
  approved_at: string | null;
  is_current: boolean;
  approval_expires_at: string | null;
  /** Present for blocked devices; null means permanently blocked. */
  blocked_until?: string | null;
  /** Set on a pending device that can receive share B in a one-time hybrid envelope. */
  one_time_x25519_public_key?: string;
  one_time_mlkem_public_key?: string;
  /** Base64 Ed25519 public key for a framed share-B wrap. Null for legacy 32-byte shares. */
  share_wrap_ed25519_public_key?: string | null;
  /** Base64 ML-KEM-768 encapsulation key for a framed share-B wrap. */
  share_wrap_pq_public_key?: string | null;
  /** Base64 dedicated X25519 wrap public key when the share frame is v2. */
  share_wrap_x25519_public_key?: string | null;
}

/** `POST /devices/:deviceId/approve`. */
export interface DeviceApproveRequestDto {
  /** Base64 hybrid envelope of the approver's 32-byte share B for one-time delivery. */
  share_delivery_envelope?: string;
  /**
   * Base64 hybrid share-B envelope to store on the pending device.
   * Required when `share_delivery_envelope` is omitted.
   */
  device_share?: string;
}

/**
 * `GET /devices/:deviceId/share-delivery` success body.
 * Both fields are null while the pending device is still waiting for an approver
 * (or after the envelope was claimed / expired and cleared).
 */
export interface DeviceShareDeliveryResponseDto {
  share_delivery_envelope: string | null;
  expires_at: string | null;
}

/** `POST /devices/:deviceId/share-delivery/confirm` request body. */
export interface DeviceShareDeliveryConfirmRequestDto {
  device_share: string;
}

/** `GET /devices` success body. */
export interface DeviceListResponseDto {
  devices: DeviceListItemDto[];
  pending: DeviceListItemDto[];
  blocked: DeviceListItemDto[];
}

/** `PATCH /devices/:deviceId` request body. */
export interface DevicePatchRequestDto {
  device_name: string;
}

/** `PATCH /devices/:deviceId` success body. */
export interface DevicePatchResponseDto {
  device_id: EntityId;
  device_name: string;
}

/** `POST /devices/:deviceId/revoke` request body. */
export interface DeviceRevokeRequestDto {
  reason?: string;
  /**
   * When true, allows revoking the caller device identified by `X-Device-Id`
   * (sign-out / logout path). Omitted or false rejects that case with 403.
   */
  sign_out?: boolean;
}

/** `POST /devices/:deviceId/revoke` success body. */
export interface DeviceRevokeResponseDto {
  device_id: EntityId;
  status: "revoked";
}

/** `POST /auth/register/complete` request body (snake_case on wire). */
export interface RegisterCompleteRequestDto {
  /** Opaque auth state id from email confirm (CSPRNG hex; not a snowflake entity id). */
  auth_state_id: string;
  user_public_key: string;
  /** ML-KEM-768 encapsulation key (1184 raw bytes), standard base64. */
  user_public_pq_key: string;
  /** ML-DSA-65 verifying key (1952 raw bytes), standard base64. */
  user_public_mldsa_key: string;
  /**
   * Dedicated X25519 identity public key (32 raw bytes), standard base64.
   * Optional for older clients; current clients always send it.
   * Stored at registration only when {@link user_public_x25519_key_signature} is
   * also present and verifies for {@link user_id} (same attestation as
   * `POST /account/identity/x25519-key`). Without a signature the key is not
   * stored; clients publish via that endpoint right after registration.
   */
  user_public_x25519_key?: string;
  /**
   * Ed25519 attestation over {@link user_id} + {@link user_public_x25519_key}
   * (64 raw bytes), standard base64. Required to persist the X25519 public key
   * during registration; requires {@link user_id}.
   */
  user_public_x25519_key_signature?: string;
  /**
   * Client-chosen snowflake user id. Required when sending
   * {@link user_public_x25519_key_signature} so the attestation can bind to it.
   * Ignored when no X25519 signature is present (server allocates the id).
   */
  user_id?: string;
  encrypted_private_key: EncryptedBlobDto;
  server_key_share: string;
  password_kdf_salt: string;
  password_kdf_params_version: number;
  /**
   * Client attestation that the new master password meets
   * {@link MASTER_PASSWORD_POLICY_VERSION}. The server checks the version
   * only and never receives the password.
   */
  master_password_policy_version: number;
  device_public_key: string;
  device_share: string;
  device_fingerprint: string;
  device_name: string;
  /** Optional label for the default personal workspace only; server default is `Personal`. */
  personal_workspace_name?: string;
  /**
   * Optional label for the personal vault created at registration.
   * Independent of workspace name; server default is `Personal vault`.
   */
  personal_vault_name?: string;
  platform?: string;
  os_name?: string;
  os_version?: string;
  app_version?: string;
  client_type?: string;
  user_agent?: string;
  metadata?: RegisterCompleteMetadataDto;
  /** Optional; stored server-side to restore UI after clearing browser storage. */
  first_name?: string;
  last_name?: string;
  /**
   * Optional UI locale preference (`users.locale`).
   * Server stores only supported AppLocale tags; unknown/absent → NULL.
   */
  locale?: string;
  /**
   * Standard base64 of the 32-byte login key derived from the new master password.
   * Not the password and not password share C. Omitted by older clients.
   */
  login_key?: string;
}

/** `POST /auth/register/complete` success body (snake_case on wire). */
export interface RegisterCompleteResponseDto {
  user_id: EntityId;
  workspace_id: EntityId;
  vault_id: EntityId;
  device_id: EntityId;
  device_status: "trusted";
  /**
   * When registration consumed a one-time invite, the workspace that was joined.
   * Distinct from personal `workspace_id`. Clients should prefer this as the
   * current workspace after invite-link registration.
   */
  accepted_workspace_id?: EntityId;
  /**
   * Short-lived bootstrap Bearer for recovery key enroll + export ack only.
   * Present on the first successful completion; omitted on idempotent replay.
   */
  access_token?: string;
  expires_at?: string;
  token_type?: "Bearer";
  /** When `access_token` is present: `registration_recovery`. */
  scope?: "registration_recovery";
}

/** First-sign-in product tour step index (web). */
export type ProductTourStep = 1 | 2 | 3 | 4;

/**
 * `GET /account/profile` (Bearer) — non-sensitive display fields for UI.
 * Pending (not-yet-approved) sessions receive only `first_name` / `last_name`.
 */
export interface AccountProfileResponseDto {
  /** Absent for pending name-only responses. */
  email?: string;
  first_name: string | null;
  last_name: string | null;
  /** Absent for pending name-only responses. */
  locale?: string | null;
  /** Absent for pending name-only responses. */
  billing_region?: string | null;
  /** Inactivity timeout before vault locks on device (seconds); server default 900 (15 min). */
  vault_idle_lock_seconds?: number;
  /** ISO timestamp of last master-password set/change; null if unknown (legacy). */
  master_password_changed_at?: string | null;
  /** When true, the first-sign-in product tour will not be shown again. */
  product_tour_completed?: boolean;
  /** Current product tour step (1–4) while `product_tour_completed` is false. */
  product_tour_step?: ProductTourStep;
}

/** `PATCH /account/profile` (Bearer) — non-sensitive account preferences. */
export interface AccountProfileUpdateRequestDto {
  first_name?: string | null;
  last_name?: string | null;
  locale?: string | null;
  billing_region?: string | null;
  /** Inactivity timeout before vault locks on device (seconds); 60…86400. */
  vault_idle_lock_seconds?: number;
  /** Mark the first-sign-in product tour finished or skipped. */
  product_tour_completed?: boolean;
  /** Persist the current product tour step (1–4). */
  product_tour_step?: ProductTourStep;
}

/** `POST /account/master-password/change` (Bearer) — opaque split-key rebalance only. */
export interface AccountMasterPasswordChangeRequestDto {
  server_key_share: string;
  password_kdf_salt: string;
  password_kdf_params_version: number;
  /**
   * Client attestation that the new master password meets
   * {@link MASTER_PASSWORD_POLICY_VERSION}. The server checks the version
   * only and never receives the password.
   */
  master_password_policy_version: number;
  /**
   * Standard base64 of the 32-byte login key for the new master password.
   * When omitted, the server clears any stored login verifier.
   */
  login_key?: string;
}

/** `GET /account/login-verifier` (Bearer). */
export interface LoginVerifierStatusDto {
  enrolled: boolean;
}

/** `POST /account/login-verifier` (Bearer). */
export interface LoginVerifierEnrollRequestDto {
  /** Standard base64 of the 32-byte login key. Not the master password. */
  login_key: string;
}

/** `POST /account/master-password/change` success body. */
export interface AccountMasterPasswordChangeResponseDto {
  master_password_changed_at: string;
}

/** `POST /account/identity/mldsa-key` — bind an ML-DSA-65 verifying key to the account. */
export interface MldsaIdentityKeyUploadRequestDto {
  /** ML-DSA-65 verifying key (1952 raw bytes), standard base64. */
  public_key: string;
  /** Re-encrypted identity bundle that includes the ML-DSA-65 seed. */
  encrypted_private_key: EncryptedBlobDto;
  /** Ed25519 signature by the account identity key over the upload statement. */
  signature: string;
}

/** `POST /account/identity/mldsa-key` success body. */
export interface MldsaIdentityKeyUploadResponseDto {
  public_mldsa_key: string;
  status: "stored";
}

/** `POST /account/identity/x25519-key` — bind a dedicated X25519 identity key to the account. */
export interface X25519IdentityKeyUploadRequestDto {
  /** X25519 public key (32 raw bytes), standard base64. */
  public_key: string;
  /** Ed25519 attestation over userId + public_key (64 raw bytes), standard base64. */
  public_key_signature: string;
  /** Re-encrypted identity bundle that includes the X25519 secret. */
  encrypted_private_key: EncryptedBlobDto;
  /** Ed25519 signature by the account identity key over the upload statement. */
  signature: string;
}

/** `POST /account/identity/x25519-key` success body. */
export interface X25519IdentityKeyUploadResponseDto {
  public_x25519_key: string;
  status: "stored";
}

/** Signed proof for `POST /account/vault-unlock` (identity Ed25519). */
export interface VaultUnlockAttestationDto {
  purpose: "account.vault_unlock";
  user_id: string;
  recorded_at: string;
  signature: string;
}

/** `POST /account/vault-unlock` with a signed attestation. */
export interface VaultUnlockRecordRequestDto {
  attestation: VaultUnlockAttestationDto;
}

/** `POST /account/vault-unlock` failure report (no secrets). */
export interface VaultUnlockFailureRequestDto {
  failure: true;
}

/** `POST /account/vault-unlock` success / failure-ack body. */
export interface VaultUnlockRecordResponseDto {
  recorded: boolean;
  locked?: boolean;
  remaining_ms?: number;
}

/** `GET /account/vault-unlock/status` body. */
export interface VaultUnlockAttemptStatusDto {
  locked: boolean;
  remaining_ms: number;
}

/** `POST /account/email-change/start` and `/resend` success body. */
export interface AccountEmailChangeStartResponseDto {
  challengeId: string;
  expiresAt: string;
  resendAvailableAt: string;
}

/** `POST /account/email-change/start` request body. */
export interface AccountEmailChangeStartRequestDto {
  email: string;
  locale?: string;
}

/** `POST /account/email-change/resend` request body. */
export interface AccountEmailChangeResendRequestDto {
  challengeId: string;
  locale?: string;
}

/** `POST /account/email-change/confirm` request body. */
export interface AccountEmailChangeConfirmRequestDto {
  challengeId: string;
  code: string;
}

/** `POST /account/email-change/confirm` success body. */
export interface AccountEmailChangeConfirmResponseDto {
  email: string;
}

/** `GET /vault/unlock-bootstrap?device_fingerprint=...` (Bearer) — split-key material to re-hydrate the client. */
export interface VaultUnlockBootstrapResponseDto {
  server_key_share: string;
  device_share: string;
  password_kdf_salt: string;
  password_kdf_params_version: number;
  encrypted_private_key: EncryptedBlobDto;
}

/** `GET /workspaces/:workspaceId/item-category-preferences` (Bearer). */
export interface WorkspaceItemCategoryPreferencesResponseDto {
  favorite_category_ids: string[];
  favorite_template_ids: string[];
  favorite_order: string[];
  /** When true, skip auto-creating personal_data after unlock (deleted or legacy member). */
  personal_data_bootstrap_dismissed: boolean;
}

/**
 * `PUT /workspaces/:workspaceId/item-category-preferences` (Bearer).
 * Favorites fields update favorites; `personal_data_bootstrap_dismissed` alone is enough to set the flag.
 */
export interface WorkspaceItemCategoryPreferencesUpdateRequestDto {
  favorite_category_ids?: string[];
  favorite_template_ids?: string[];
  favorite_order?: string[];
  personal_data_bootstrap_dismissed?: boolean;
}

export interface WorkspaceItemTemplatePayloadDto {
  record_name: string;
  vault_id: EntityId;
  folder_id: string;
  sections: unknown[];
  tags: string[];
  favicon_source?: ItemFaviconSource;
}

export interface WorkspaceItemTemplateDto {
  id: EntityId;
  name: string;
  category_id: string;
  payload: WorkspaceItemTemplatePayloadDto;
  favicon_id?: EntityId;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceItemTemplatesListResponseDto {
  templates: WorkspaceItemTemplateDto[];
}

export interface WorkspaceItemTemplateCreateRequestDto {
  /** Optional; ignored by the API. Template ids are always allocated server-side. */
  id?: EntityId;
  name: string;
  category_id: string;
  payload: WorkspaceItemTemplatePayloadDto;
  favicon_id?: EntityId;
}

export interface WorkspaceItemTemplateCreateResponseDto {
  template: WorkspaceItemTemplateDto;
}

export interface WorkspaceItemTemplateUpdateRequestDto {
  name: string;
  category_id: string;
  payload: WorkspaceItemTemplatePayloadDto;
  favicon_id?: EntityId | null;
}

export interface WorkspaceItemTemplateUpdateResponseDto {
  template: WorkspaceItemTemplateDto;
}
