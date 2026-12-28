import type {
  CapsuleCreateRequestDto,
  CapsuleOwnerDetailDto,
  CapsuleUpdateRequestDto,
  CapsuleApprovalListResponseDto,
  CapsuleApprovalResolveResponseDto,
  CapsuleApprovalEligibilityDto,
  CapsuleApprovalStatusDto,
  CapsuleDefaultsListResponseDto,
  CapsuleDefaultsUpsertRequestDto,
  CapsuleDefaultsUpsertResponseDto,
  CapsuleListResponseDto,
  CapsuleMetadataDto,
  CapsuleOpenResponseDto,
  ClientCryptoCapabilities,
  CoreApiErrorBody,
  CryptoRolloutMode,
  DeviceBindChallengeResponseDto,
  DeviceBindSessionRequestDto,
  DeviceKeyRebindRequestDto,
  DeviceRegisterRequestDto,
  DeviceRegisterResponseDto,
  DeviceApprovalRetryResponseDto,
  DeviceApprovalStatusResponseDto,
  DeviceRejectResponseDto,
  DeviceBlockRequestDto,
  DeviceBlockResponseDto,
  DeviceUnblockRequestDto,
  DeviceUnblockResponseDto,
  DeviceListResponseDto,
  DevicePatchRequestDto,
  DevicePatchResponseDto,
  DeviceRevokeRequestDto,
  DeviceRevokeResponseDto,
  EncryptedBlobDto,
  SyncAppendEventRequestDto,
  SyncAppendEventsBatchRequestDto,
  SyncAppendEventsBatchResponseDto,
  SyncEventWireDto,
  SyncEventsListResponseDto,
  WorkspacePersonalEventWireDto,
  WorkspacePersonalEventsListResponseDto,
  VaultKeyGetResponseDto,
  VaultShareRevokeRequestDto,
  VaultShareUpsertRequestDto,
  VaultSharesListResponseDto,
  Vault,
  VaultUnlockBootstrapResponseDto,
  Workspace,
  WorkspaceClientSettingsResponseDto,
  WorkspaceClientSettingsUpdateRequestDto,
  WorkspaceKeyGrantWrapRequestDto,
  WorkspaceKeyPublishRequestDto,
  WorkspaceKeyRotationDto,
  WorkspaceKeyStateDto,
  WorkspaceLogoPutResponseDto,
  AccountProfileResponseDto,
  AccountProfileUpdateRequestDto,
  AccountMasterPasswordChangeRequestDto,
  AccountMasterPasswordChangeResponseDto,
  LoginVerifierEnrollRequestDto,
  LoginVerifierStatusDto,
  MldsaIdentityKeyUploadRequestDto,
  MldsaIdentityKeyUploadResponseDto,
  X25519IdentityKeyUploadRequestDto,
  X25519IdentityKeyUploadResponseDto,
  VaultUnlockAttestationDto,
  VaultUnlockAttemptStatusDto,
  VaultUnlockRecordResponseDto,
  AccountEmailChangeConfirmRequestDto,
  AccountEmailChangeConfirmResponseDto,
  AccountEmailChangeResendRequestDto,
  AccountEmailChangeStartRequestDto,
  AccountEmailChangeStartResponseDto,
  AccountLoginMethodsPrimaryPatchDto,
  AccountLoginMethodsResponseDto,
  AccountRecoveryKeyEnrollRequestDto,
  AccountRecoveryKeyProveRequestDto,
  AccountRecoveryKeyProveResponseDto,
  AccountRecoveryKeyEnrollResponseDto,
  AccountRecoveryKeyWrapResponseDto,
  AccountRecoverySettingsUpdateRequestDto,
  AccountRecoveryStatusResponseDto,
  PasskeyApprovalOptionsResponseDto,
  PasskeyApprovalVerifyRequestDto,
  PasskeyApprovalVerifyResponseDto,
  PasskeyHandoffResponseDto,
  WebAuthnCredentialRenameRequestDto,
  PasskeyShareWrapOptionsResponseDto,
  PasskeyShareWrapVerifyRequestDto,
  PasskeyShareWrapVerifyResponseDto,
  WebAuthnAuthenticatorAttachment,
  WebAuthnCeremonyOptionsResponseDto,
  WebAuthnRegisterOptionsRequestDto,
  WebAuthnRegisterVerifyRequestDto,
  WorkspaceItemCategoryPreferencesResponseDto,
  WorkspaceItemCategoryPreferencesUpdateRequestDto,
  WorkspaceItemTemplateCreateRequestDto,
  WorkspaceItemTemplateCreateResponseDto,
  WorkspaceItemTemplateUpdateRequestDto,
  WorkspaceItemTemplateUpdateResponseDto,
  WorkspaceItemTemplatesListResponseDto,
  WorkspaceSettingsResponseDto,
  WorkspaceSettingsUpdateRequestDto,
  ServerMailSettingsResponseDto,
  ServerMailSettingsUpdateRequestDto,
  ServerMailTestEmailRequestDto,
  WorkspaceDeleteRequestDto,
  WorkspacePlanChangeRequestDto,
  WorkspacePlanChangeRequestResponseDto,
  WorkspacePlanChangeRequestStatusDto,
  WorkspaceRolesListResponseDto,
  WorkspaceProfilesListResponseDto,
  VaultCreateRequestDto,
  VaultUpdateRequestDto,
  WorkspaceMembersListResponseDto,
  WorkspaceMemberDirectoryResponseDto,
  WorkspaceMePermissionsResponseDto,
  MeVaultProfilesResponseDto,
  WorkspaceInvitationsCreateRequestDto,
  WorkspaceInvitationsCreateResponseDto,
  WorkspaceInvitationCopyLinkResponseDto,
  WorkspaceInvitationResendResponseDto,
  WorkspaceInvitationUpdateRequestDto,
  WorkspaceMemberUpdateRequestDto,
  MemberVaultAccessResponseDto,
  MemberVaultAccessUpdateRequestDto,
  InvitationVaultAccessResponseDto,
  InvitationVaultAccessUpdateRequestDto,
  InvitationPreviewDto,
  InvitationAcceptResponseDto,
  PendingVaultWrapsResponseDto,
  VaultAccessResponseDto,
  VaultAccessUpdateRequestDto,
} from "@okkey/types";
import { SYNC_EVENTS_BATCH_MAX, isClientPqCapable } from "@okkey/types";

export interface ApiClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Merged into every request after defaults (e.g. `X-User-Id` for authenticated routes). */
  defaultHeaders?: Record<string, string>;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly body: CoreApiErrorBody;

  constructor(status: number, body: CoreApiErrorBody) {
    super(`${body.error}: ${body.message}`);
    this.name = "ApiRequestError";
    this.status = status;
    this.body = body;
  }
}

/** Server code when this app build cannot continue and must be updated. */
export const CLIENT_UPGRADE_REQUIRED = "CLIENT_UPGRADE_REQUIRED";
/** Advertised by current clients that understand an ML-DSA-65 identity bundle. */
export const MLDSA_IDENTITY_CAPABILITY = "mldsa-identity-v2";
/** Advertised by current clients that understand a dedicated-X25519 identity bundle. */
export const X25519_IDENTITY_CAPABILITY = "x25519-identity-v3";
export const CLIENT_CAPABILITY_HEADER = "X-Okkey-Client-Capabilities";
export const CURRENT_CLIENT_CAPABILITIES = `${MLDSA_IDENTITY_CAPABILITY},${X25519_IDENTITY_CAPABILITY}`;

export function isClientUpgradeRequiredError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const body = (error as { body?: { error?: unknown } }).body;
  return body?.error === CLIENT_UPGRADE_REQUIRED;
}

export interface ApiRequestOptions {
  /** Merged over defaultHeaders for this request only. */
  headers?: Record<string, string>;
}

export class ApiClient {
  private baseUrl: string;
  private fetchImpl: typeof fetch;
  private defaultHeaders: Record<string, string>;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    // Native `fetch` must be bound; storing it unbound causes "Illegal invocation" when called.
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.defaultHeaders = {
      [CLIENT_CAPABILITY_HEADER]: CURRENT_CLIENT_CAPABILITIES,
      ...(options.defaultHeaders ?? {}),
    };
  }

  async get<T>(path: string, options?: ApiRequestOptions): Promise<T> {
    return this.request<T>("GET", path, undefined, options);
  }

  async post<T>(path: string, body?: unknown, options?: ApiRequestOptions): Promise<T> {
    return this.request<T>("POST", path, body, options);
  }

  async patch<T>(path: string, body?: unknown, options?: ApiRequestOptions): Promise<T> {
    return this.request<T>("PATCH", path, body, options);
  }

  async put<T>(path: string, body?: unknown, options?: ApiRequestOptions): Promise<T> {
    return this.request<T>("PUT", path, body, options);
  }

  async delete<T>(path: string, body?: unknown, options?: ApiRequestOptions): Promise<T> {
    return this.request<T>("DELETE", path, body, options);
  }

  async putBytes<T>(path: string, bytes: Uint8Array, options?: ApiRequestOptions): Promise<T> {
    return this.requestBytes<T>("PUT", path, bytes, options);
  }

  async getBytes(path: string, options?: ApiRequestOptions): Promise<{ bytes: Uint8Array; headers: Headers }> {
    const headers: Record<string, string> = { ...this.defaultHeaders, ...options?.headers };
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, { method: "GET", headers });
    if (!res.ok) {
      const raw: unknown = await res.json().catch(() => null);
      throw new ApiRequestError(res.status, parseCoreApiErrorBody(raw, res));
    }
    return { bytes: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
  }

  private async requestBytes<T>(
    method: string,
    path: string,
    bytes: Uint8Array,
    options?: ApiRequestOptions,
  ): Promise<T> {
    const headers: Record<string, string> = {
      ...this.defaultHeaders,
      ...options?.headers,
      "Content-Type": "application/octet-stream",
    };
    const body = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(body).set(bytes);
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, { method, headers, body });
    if (!res.ok) {
      const raw: unknown = await res.json().catch(() => null);
      throw new ApiRequestError(res.status, parseCoreApiErrorBody(raw, res));
    }
    const text = await res.text();
    const trimmed = text.trim();
    if (!trimmed) {
      throw new SyntaxError("empty API response body");
    }
    return JSON.parse(trimmed) as T;
  }

  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options?: ApiRequestOptions,
  ): Promise<T> {
    const headers: Record<string, string> = { ...this.defaultHeaders, ...options?.headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (!res.ok) {
      const raw: unknown = await res.json().catch(() => null);
      throw new ApiRequestError(res.status, parseCoreApiErrorBody(raw, res));
    }

    const text = await res.text();
    const trimmed = text.trim();
    if (!trimmed) {
      throw new SyntaxError("empty API response body");
    }
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      throw new SyntaxError("API response is not valid JSON");
    }
  }
}

function parseCoreApiErrorBody(raw: unknown, res: Response): CoreApiErrorBody {
  if (
    raw &&
    typeof raw === "object" &&
    "error" in raw &&
    "message" in raw &&
    "requestId" in raw
  ) {
    const o = raw as Record<string, unknown>;
    const details = o.details;
    return {
      error: String(o.error),
      message: String(o.message),
      requestId: String(o.requestId),
      ...(details !== undefined &&
      details !== null &&
      typeof details === "object" &&
      !Array.isArray(details)
        ? { details: details as Record<string, unknown> }
        : {}),
    };
  }

  return {
    error: "UNKNOWN",
    message: res.statusText || "request failed",
    requestId: "unknown",
  };
}

/** Header for the approval-status credential. It does not authenticate any other route. */
export const DEVICE_APPROVAL_STATUS_HEADER = "X-Device-Approval-Token";

/** API client with `Authorization: Bearer` for Vault, Sync, and Device routes. */
export function createBearerApiClient(
  baseUrl: string,
  accessToken: string,
  defaultHeaders?: Record<string, string>,
): ApiClient {
  return new ApiClient({
    baseUrl,
    defaultHeaders: { Authorization: `Bearer ${accessToken}`, ...defaultHeaders },
  });
}

/** Typed helpers for authenticated Core HTTP API (vault metadata, sync, devices). */
export interface CoreApiClientOptions {
  cryptoRolloutMode?: CryptoRolloutMode;
  capabilities?: Partial<ClientCryptoCapabilities>;
  /** Extra default headers (e.g. `Accept-Language` from UI locale). */
  defaultHeaders?: Record<string, string>;
}

export class CoreApiClient {
  private readonly cryptoRolloutMode: CryptoRolloutMode;
  private readonly capabilities: Partial<ClientCryptoCapabilities> | undefined;

  constructor(private readonly api: ApiClient, options: CoreApiClientOptions = {}) {
    this.cryptoRolloutMode = options.cryptoRolloutMode ?? "compat";
    this.capabilities = options.capabilities;
  }

  /** Underlying HTTP client for enterprise API extensions. */
  getHttpClient(): ApiClient {
    return this.api;
  }

  listWorkspaces(): Promise<Workspace[]> {
    return this.api.get<Workspace[]>("/workspaces");
  }

  /** Requires enterprise SaaS tenancy plugin (`POST /workspaces`). OSS API returns 404. */
  createWorkspace(body: {
    name: string;
    /** Localized personal vault label; server default is `Personal vault`. */
    personal_vault_name?: string;
  }): Promise<{
    id: string;
    name: string;
    ownerId: string;
    planTier: string;
    vaultId: string;
  }> {
    return this.api.post("/workspaces", body);
  }

  getVaultUnlockBootstrap(deviceFingerprint: string): Promise<VaultUnlockBootstrapResponseDto> {
    const q = new URLSearchParams({ device_fingerprint: deviceFingerprint });
    return this.api.get<VaultUnlockBootstrapResponseDto>(`/vault/unlock-bootstrap?${q.toString()}`);
  }

  getAccountProfile(): Promise<AccountProfileResponseDto> {
    return this.api.get<AccountProfileResponseDto>("/account/profile");
  }

  updateAccountProfile(body: AccountProfileUpdateRequestDto): Promise<AccountProfileResponseDto> {
    return this.api.patch<AccountProfileResponseDto>("/account/profile", body);
  }

  getLoginMethods(): Promise<AccountLoginMethodsResponseDto> {
    return this.api.get<AccountLoginMethodsResponseDto>("/account/login-methods");
  }

  setPrimaryLoginMethod(
    body: AccountLoginMethodsPrimaryPatchDto,
  ): Promise<AccountLoginMethodsResponseDto> {
    return this.api.patch<AccountLoginMethodsResponseDto>("/account/login-methods/primary", body);
  }

  webauthnRegisterOptions(
    body: WebAuthnRegisterOptionsRequestDto,
  ): Promise<WebAuthnCeremonyOptionsResponseDto> {
    return this.api.post<WebAuthnCeremonyOptionsResponseDto>(
      "/account/webauthn/register/options",
      body,
    );
  }

  webauthnRegisterVerify(
    body: WebAuthnRegisterVerifyRequestDto,
  ): Promise<AccountLoginMethodsResponseDto> {
    return this.api.post<AccountLoginMethodsResponseDto>(
      "/account/webauthn/register/verify",
      body,
    );
  }

  deleteWebauthnCredential(credentialId: string): Promise<AccountLoginMethodsResponseDto> {
    return this.api.delete<AccountLoginMethodsResponseDto>(
      `/account/webauthn/credentials/${encodeURIComponent(credentialId)}`,
    );
  }

  renameWebauthnCredential(
    credentialId: string,
    body: WebAuthnCredentialRenameRequestDto,
  ): Promise<AccountLoginMethodsResponseDto> {
    return this.api.patch<AccountLoginMethodsResponseDto>(
      `/account/webauthn/credentials/${encodeURIComponent(credentialId)}`,
      body,
    );
  }

  deleteWebauthnCredentialsByAttachment(
    attachment: WebAuthnAuthenticatorAttachment,
  ): Promise<AccountLoginMethodsResponseDto> {
    const q = new URLSearchParams({ attachment });
    return this.api.delete<AccountLoginMethodsResponseDto>(
      `/account/webauthn/credentials?${q.toString()}`,
    );
  }

  passkeyShareWrapOptions(credentialId: string): Promise<PasskeyShareWrapOptionsResponseDto> {
    return this.api.post<PasskeyShareWrapOptionsResponseDto>(
      `/account/webauthn/credentials/${encodeURIComponent(credentialId)}/share-wrap/options`,
      {},
    );
  }

  passkeyShareWrapVerify(
    credentialId: string,
    body: PasskeyShareWrapVerifyRequestDto,
  ): Promise<PasskeyShareWrapVerifyResponseDto> {
    return this.api.post<PasskeyShareWrapVerifyResponseDto>(
      `/account/webauthn/credentials/${encodeURIComponent(credentialId)}/share-wrap/verify`,
      body,
    );
  }

  deletePasskeyShareWrap(credentialId: string): Promise<{ credential_id: string; has_share_wrap: false }> {
    return this.api.delete<{ credential_id: string; has_share_wrap: false }>(
      `/account/webauthn/credentials/${encodeURIComponent(credentialId)}/share-wrap`,
    );
  }

  passkeyApprovalOptions(deviceId: string): Promise<PasskeyApprovalOptionsResponseDto> {
    return this.api.post<PasskeyApprovalOptionsResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/passkey-approval/options`,
      {},
    );
  }

  passkeyApprovalVerify(
    deviceId: string,
    body: PasskeyApprovalVerifyRequestDto,
  ): Promise<PasskeyApprovalVerifyResponseDto> {
    return this.api.post<PasskeyApprovalVerifyResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/passkey-approval/verify`,
      body,
    );
  }

  /** Pending-device session: open a short-lived handoff the web tab can finish. */
  createPasskeyHandoff(deviceId: string): Promise<PasskeyHandoffResponseDto> {
    return this.api.post<PasskeyHandoffResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/passkey-approval/handoff`,
      {},
    );
  }

  /** Pending-device session: poll until the web tab confirms, rejects, or the handoff expires. */
  getPasskeyHandoff(deviceId: string, handoffId: string): Promise<PasskeyHandoffResponseDto> {
    return this.api.get<PasskeyHandoffResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/passkey-approval/handoff/${encodeURIComponent(handoffId)}`,
    );
  }

  changeMasterPassword(
    body: AccountMasterPasswordChangeRequestDto,
  ): Promise<AccountMasterPasswordChangeResponseDto> {
    return this.api.post<AccountMasterPasswordChangeResponseDto>("/account/master-password/change", body);
  }

  getLoginVerifierStatus(): Promise<LoginVerifierStatusDto> {
    return this.api.get<LoginVerifierStatusDto>("/account/login-verifier");
  }

  enrollLoginVerifier(body: LoginVerifierEnrollRequestDto): Promise<LoginVerifierStatusDto> {
    return this.api.post<LoginVerifierStatusDto>("/account/login-verifier", body);
  }

  /** Publish the account ML-DSA-65 verifying key, authenticated by the Ed25519 identity key. */
  uploadMlDsaIdentityKey(
    body: MldsaIdentityKeyUploadRequestDto,
  ): Promise<MldsaIdentityKeyUploadResponseDto> {
    return this.api.post<MldsaIdentityKeyUploadResponseDto>("/account/identity/mldsa-key", body);
  }

  /** Publish the dedicated X25519 identity key, authenticated by the Ed25519 identity key. */
  uploadX25519IdentityKey(
    body: X25519IdentityKeyUploadRequestDto,
  ): Promise<X25519IdentityKeyUploadResponseDto> {
    return this.api.post<X25519IdentityKeyUploadResponseDto>("/account/identity/x25519-key", body);
  }

  /** Reports a successful vault unlock with a signed attestation (no secrets). */
  recordVaultUnlock(attestation: VaultUnlockAttestationDto): Promise<VaultUnlockRecordResponseDto> {
    return this.api.post<VaultUnlockRecordResponseDto>("/account/vault-unlock", { attestation });
  }

  /** Reports a failed local unlock attempt (increments server-side attempt budget). */
  reportVaultUnlockFailure(): Promise<VaultUnlockRecordResponseDto> {
    return this.api.post<VaultUnlockRecordResponseDto>("/account/vault-unlock", { failure: true });
  }

  /** Server-authoritative unlock attempt lockout status. */
  getVaultUnlockAttemptStatus(): Promise<VaultUnlockAttemptStatusDto> {
    return this.api.get<VaultUnlockAttemptStatusDto>("/account/vault-unlock/status");
  }

  startAccountEmailChange(
    body: AccountEmailChangeStartRequestDto,
  ): Promise<AccountEmailChangeStartResponseDto> {
    return this.api.post<AccountEmailChangeStartResponseDto>("/account/email-change/start", body);
  }

  resendAccountEmailChangeCode(
    body: AccountEmailChangeResendRequestDto,
  ): Promise<AccountEmailChangeStartResponseDto> {
    return this.api.post<AccountEmailChangeStartResponseDto>("/account/email-change/resend", body);
  }

  confirmAccountEmailChange(
    body: AccountEmailChangeConfirmRequestDto,
  ): Promise<AccountEmailChangeConfirmResponseDto> {
    return this.api.post<AccountEmailChangeConfirmResponseDto>("/account/email-change/confirm", body);
  }

  listWorkspaceVaults(workspaceId: string): Promise<Vault[]> {
    return this.api.get<Vault[]>(`/workspaces/${encodeURIComponent(workspaceId)}/vaults`);
  }

  createWorkspaceVault(workspaceId: string, body: VaultCreateRequestDto): Promise<Vault> {
    return this.api.post<Vault>(`/workspaces/${encodeURIComponent(workspaceId)}/vaults`, body);
  }

  listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMembersListResponseDto> {
    return this.api.get<WorkspaceMembersListResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members`,
    );
  }

  listWorkspaceMemberDirectory(workspaceId: string): Promise<WorkspaceMemberDirectoryResponseDto> {
    return this.api.get<WorkspaceMemberDirectoryResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/member-directory`,
    );
  }

  getWorkspaceMePermissions(workspaceId: string): Promise<WorkspaceMePermissionsResponseDto> {
    return this.api.get<WorkspaceMePermissionsResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/me/permissions`,
    );
  }

  getWorkspaceMeVaultProfiles(workspaceId: string): Promise<MeVaultProfilesResponseDto> {
    return this.api.get<MeVaultProfilesResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/me/vault-profiles`,
    );
  }

  getInvitationByToken(token: string): Promise<InvitationPreviewDto> {
    return this.api.get<InvitationPreviewDto>(
      `/invitations/${encodeURIComponent(token)}`,
    );
  }

  acceptInvitation(token: string): Promise<InvitationAcceptResponseDto> {
    return this.api.post<InvitationAcceptResponseDto>(
      `/invitations/${encodeURIComponent(token)}/accept`,
      {},
    );
  }

  listPendingVaultWraps(workspaceId: string): Promise<PendingVaultWrapsResponseDto> {
    return this.api.get<PendingVaultWrapsResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/pending-vault-wraps`,
    );
  }

  createWorkspaceInvitations(
    workspaceId: string,
    body: WorkspaceInvitationsCreateRequestDto,
  ): Promise<WorkspaceInvitationsCreateResponseDto> {
    return this.api.post<WorkspaceInvitationsCreateResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
      body,
    );
  }

  resendWorkspaceInvitation(
    workspaceId: string,
    invitationId: string,
  ): Promise<WorkspaceInvitationResendResponseDto> {
    return this.api.post<WorkspaceInvitationResendResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}/resend`,
      {},
    );
  }

  copyWorkspaceInvitationLink(
    workspaceId: string,
    invitationId: string,
  ): Promise<WorkspaceInvitationCopyLinkResponseDto> {
    return this.api.post<WorkspaceInvitationCopyLinkResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}/copy-link`,
      {},
    );
  }

  revokeWorkspaceInvitation(workspaceId: string, invitationId: string): Promise<{ revoked: true }> {
    return this.api.delete<{ revoked: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`,
    );
  }

  updateWorkspaceInvitation(
    workspaceId: string,
    invitationId: string,
    body: WorkspaceInvitationUpdateRequestDto,
  ): Promise<{ updated: true }> {
    return this.api.patch<{ updated: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`,
      body,
    );
  }

  getInvitationVaultAccess(
    workspaceId: string,
    invitationId: string,
  ): Promise<InvitationVaultAccessResponseDto> {
    return this.api.get<InvitationVaultAccessResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}/vault-access`,
    );
  }

  updateInvitationVaultAccess(
    workspaceId: string,
    invitationId: string,
    body: InvitationVaultAccessUpdateRequestDto,
  ): Promise<{ updated: true }> {
    return this.api.put<{ updated: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}/vault-access`,
      body,
    );
  }

  updateWorkspaceMember(
    workspaceId: string,
    userId: string,
    body: WorkspaceMemberUpdateRequestDto,
  ): Promise<{ updated: true }> {
    return this.api.patch<{ updated: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
      body,
    );
  }

  deleteWorkspaceMember(
    workspaceId: string,
    userId: string,
    body?: { workspace_key_rotation?: WorkspaceKeyRotationDto },
  ): Promise<{ deleted: true }> {
    return this.api.delete<{ deleted: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
      body,
    );
  }

  getWorkspaceKey(workspaceId: string): Promise<WorkspaceKeyStateDto> {
    return this.api.get<WorkspaceKeyStateDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/workspace-key`,
    );
  }

  publishWorkspaceKey(
    workspaceId: string,
    body: WorkspaceKeyPublishRequestDto,
  ): Promise<{ current_version: number }> {
    return this.api.post<{ current_version: number }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/workspace-key`,
      body,
    );
  }

  grantWorkspaceKeyWrap(
    workspaceId: string,
    body: WorkspaceKeyGrantWrapRequestDto,
  ): Promise<{ key_version: number }> {
    return this.api.post<{ key_version: number }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/workspace-key/wraps`,
      body,
    );
  }

  replaceOwnWorkspaceKeyWrap(
    workspaceId: string,
    body: { encrypted_workspace_key: EncryptedBlobDto },
  ): Promise<{ key_version: number }> {
    return this.api.put<{ key_version: number }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/workspace-key/wraps/self`,
      body,
    );
  }

  getWorkspaceLogo(workspaceId: string): Promise<{ bytes: Uint8Array; keyVersion: number | null }> {
    return this.api.getBytes(`/workspaces/${encodeURIComponent(workspaceId)}/logo`).then((result) => ({
      bytes: result.bytes,
      keyVersion: Number(result.headers.get("X-Workspace-Key-Version")) || null,
    }));
  }

  putWorkspaceLogo(workspaceId: string, ciphertext: Uint8Array): Promise<WorkspaceLogoPutResponseDto> {
    return this.api.putBytes<WorkspaceLogoPutResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/logo`,
      ciphertext,
    );
  }

  deleteWorkspaceLogo(workspaceId: string): Promise<{ deleted: true }> {
    return this.api.delete<{ deleted: true }>(`/workspaces/${encodeURIComponent(workspaceId)}/logo`);
  }

  getWorkspaceClientSettings(workspaceId: string): Promise<WorkspaceClientSettingsResponseDto> {
    return this.api.get<WorkspaceClientSettingsResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/client-settings`,
    );
  }

  putWorkspaceClientSettings(
    workspaceId: string,
    body: WorkspaceClientSettingsUpdateRequestDto,
  ): Promise<WorkspaceClientSettingsResponseDto & { tile_color?: string | null }> {
    return this.api.put(`/workspaces/${encodeURIComponent(workspaceId)}/client-settings`, body);
  }

  getMemberVaultAccess(workspaceId: string, userId: string): Promise<MemberVaultAccessResponseDto> {
    return this.api.get<MemberVaultAccessResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}/vault-access`,
    );
  }

  updateMemberVaultAccess(
    workspaceId: string,
    userId: string,
    body: MemberVaultAccessUpdateRequestDto,
  ): Promise<{ updated: true }> {
    return this.api.put<{ updated: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}/vault-access`,
      body,
    );
  }

  getWorkspaceItemCategoryPreferences(
    workspaceId: string,
  ): Promise<WorkspaceItemCategoryPreferencesResponseDto> {
    return this.api.get<WorkspaceItemCategoryPreferencesResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/item-category-preferences`,
    );
  }

  updateWorkspaceItemCategoryPreferences(
    workspaceId: string,
    body: WorkspaceItemCategoryPreferencesUpdateRequestDto,
  ): Promise<WorkspaceItemCategoryPreferencesResponseDto> {
    return this.api.put<WorkspaceItemCategoryPreferencesResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/item-category-preferences`,
      body,
    );
  }

  getWorkspaceCapsuleDefaults(
    workspaceId: string,
  ): Promise<CapsuleDefaultsListResponseDto> {
    return this.api.get<CapsuleDefaultsListResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/capsule-defaults`,
    );
  }

  updateWorkspaceCapsuleDefaults(
    workspaceId: string,
    body: CapsuleDefaultsUpsertRequestDto,
  ): Promise<CapsuleDefaultsUpsertResponseDto> {
    return this.api.put<CapsuleDefaultsUpsertResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/capsule-defaults`,
      body,
    );
  }

  listWorkspaceItemTemplates(workspaceId: string): Promise<WorkspaceItemTemplatesListResponseDto> {
    return this.api.get<WorkspaceItemTemplatesListResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/item-templates`,
    );
  }

  createWorkspaceItemTemplate(
    workspaceId: string,
    body: WorkspaceItemTemplateCreateRequestDto,
  ): Promise<WorkspaceItemTemplateCreateResponseDto> {
    return this.api.post<WorkspaceItemTemplateCreateResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/item-templates`,
      body,
    );
  }

  updateWorkspaceItemTemplate(
    workspaceId: string,
    templateId: string,
    body: WorkspaceItemTemplateUpdateRequestDto,
  ): Promise<WorkspaceItemTemplateUpdateResponseDto> {
    return this.api.patch<WorkspaceItemTemplateUpdateResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/item-templates/${encodeURIComponent(templateId)}`,
      body,
    );
  }

  deleteWorkspaceItemTemplate(workspaceId: string, templateId: string): Promise<{ ok: true }> {
    return this.api.delete<{ ok: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/item-templates/${encodeURIComponent(templateId)}`,
    );
  }

  getWorkspaceSettings(workspaceId: string): Promise<WorkspaceSettingsResponseDto> {
    return this.api.get<WorkspaceSettingsResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/settings`,
    );
  }

  updateWorkspaceSettings(
    workspaceId: string,
    body: WorkspaceSettingsUpdateRequestDto,
  ): Promise<WorkspaceSettingsResponseDto> {
    return this.api.patch<WorkspaceSettingsResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/settings`,
      body,
    );
  }

  getServerMailSettings(workspaceId: string): Promise<ServerMailSettingsResponseDto> {
    return this.api.get<ServerMailSettingsResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/server-mail-settings`,
    );
  }

  updateServerMailSettings(
    workspaceId: string,
    body: ServerMailSettingsUpdateRequestDto,
  ): Promise<ServerMailSettingsResponseDto> {
    return this.api.patch<ServerMailSettingsResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/server-mail-settings`,
      body,
    );
  }

  sendServerMailTestEmail(
    workspaceId: string,
    body: ServerMailTestEmailRequestDto,
  ): Promise<ServerMailSettingsResponseDto> {
    return this.api.post<ServerMailSettingsResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/server-mail-settings/test-email`,
      body,
    );
  }

  deleteWorkspace(workspaceId: string, body: WorkspaceDeleteRequestDto): Promise<{ ok: true }> {
    return this.api.delete<{ ok: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/settings`,
      body,
    );
  }

  getWorkspacePlanChangeRequestStatus(
    workspaceId: string,
  ): Promise<WorkspacePlanChangeRequestStatusDto> {
    return this.api.get<WorkspacePlanChangeRequestStatusDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/plan-change-requests`,
    );
  }

  requestWorkspacePlanChange(
    workspaceId: string,
    body: WorkspacePlanChangeRequestDto,
  ): Promise<WorkspacePlanChangeRequestResponseDto> {
    return this.api.post<WorkspacePlanChangeRequestResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/plan-change-requests`,
      body,
    );
  }

  listWorkspaceRoles(workspaceId: string): Promise<WorkspaceRolesListResponseDto> {
    return this.api.get<WorkspaceRolesListResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/roles`,
    );
  }

  deleteWorkspaceRole(workspaceId: string, roleId: string): Promise<{ ok: true }> {
    return this.api.delete<{ ok: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/roles/${encodeURIComponent(roleId)}`,
    );
  }

  listWorkspaceProfiles(workspaceId: string): Promise<WorkspaceProfilesListResponseDto> {
    return this.api.get<WorkspaceProfilesListResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/profiles`,
    );
  }

  deleteWorkspaceProfile(workspaceId: string, profileId: string): Promise<{ ok: true }> {
    return this.api.delete<{ ok: true }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/profiles/${encodeURIComponent(profileId)}`,
    );
  }

  getVault(vaultId: string): Promise<Vault> {
    return this.api.get<Vault>(`/vaults/${encodeURIComponent(vaultId)}`);
  }

  updateVault(vaultId: string, body: VaultUpdateRequestDto): Promise<Vault> {
    return this.api.patch<Vault>(`/vaults/${encodeURIComponent(vaultId)}`, body);
  }

  deleteVault(vaultId: string): Promise<{ deleted: true }> {
    return this.api.delete<{ deleted: true }>(`/vaults/${encodeURIComponent(vaultId)}`);
  }

  getVaultAccess(vaultId: string): Promise<VaultAccessResponseDto> {
    return this.api.get<VaultAccessResponseDto>(`/vaults/${encodeURIComponent(vaultId)}/access`);
  }

  updateVaultAccess(vaultId: string, body: VaultAccessUpdateRequestDto): Promise<{ updated: true }> {
    return this.api.put<{ updated: true }>(`/vaults/${encodeURIComponent(vaultId)}/access`, body);
  }

  listVaultEvents(vaultId: string, afterVersion = 0): Promise<SyncEventsListResponseDto> {
    const q = new URLSearchParams({ afterVersion: String(afterVersion) });
    return this.api.get<SyncEventsListResponseDto>(
      `/vaults/${encodeURIComponent(vaultId)}/events?${q.toString()}`,
    );
  }

  appendVaultEvent(vaultId: string, body: SyncAppendEventRequestDto): Promise<SyncEventWireDto> {
    this.assertStrictWritePathCapability(body.encryptedBlob, "sync.append");
    return this.api.post<SyncEventWireDto>(
      `/vaults/${encodeURIComponent(vaultId)}/events`,
      body,
    );
  }

  appendVaultEventsBatch(
    vaultId: string,
    body: SyncAppendEventsBatchRequestDto,
  ): Promise<SyncAppendEventsBatchResponseDto> {
    if (!body || !Array.isArray(body.events) || body.events.length === 0) {
      throw new Error("events must be a non-empty array");
    }
    if (body.events.length > SYNC_EVENTS_BATCH_MAX) {
      throw new Error(`events batch exceeds max of ${SYNC_EVENTS_BATCH_MAX}`);
    }
    for (const event of body.events) {
      if (!event || typeof event !== "object") {
        throw new Error("each event must be an object");
      }
      this.assertStrictWritePathCapability(event.encryptedBlob, "sync.append");
    }
    return this.api.post<SyncAppendEventsBatchResponseDto>(
      `/vaults/${encodeURIComponent(vaultId)}/events/batch`,
      body,
    );
  }

  listWorkspacePersonalEvents(
    workspaceId: string,
    afterVersion = 0,
  ): Promise<WorkspacePersonalEventsListResponseDto> {
    const q = new URLSearchParams({ afterVersion: String(afterVersion) });
    return this.api.get<WorkspacePersonalEventsListResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/personal-events?${q.toString()}`,
    );
  }

  appendWorkspacePersonalEvent(
    workspaceId: string,
    body: SyncAppendEventRequestDto,
  ): Promise<WorkspacePersonalEventWireDto> {
    this.assertStrictWritePathCapability(body.encryptedBlob, "workspace-personal-sync.append");
    return this.api.post<WorkspacePersonalEventWireDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/personal-events`,
      body,
    );
  }

  getVaultKey(vaultId: string): Promise<VaultKeyGetResponseDto> {
    return this.api.get<VaultKeyGetResponseDto>(`/vaults/${encodeURIComponent(vaultId)}/key`);
  }

  replaceOwnVaultKey(
    vaultId: string,
    body: { encryptedVaultKey: EncryptedBlobDto },
  ): Promise<{ replaced: true }> {
    return this.api.put<{ replaced: true }>(
      `/vaults/${encodeURIComponent(vaultId)}/key`,
      body,
    );
  }

  listVaultShares(vaultId: string): Promise<VaultSharesListResponseDto> {
    return this.api.get<VaultSharesListResponseDto>(
      `/vaults/${encodeURIComponent(vaultId)}/shares`,
    );
  }

  shareVault(vaultId: string, body: VaultShareUpsertRequestDto): Promise<{ shared: true }> {
    this.assertStrictWritePathCapability(body.encryptedPayload, "vault.share");
    this.assertStrictWritePathCapability(body.encryptedVaultKey, "vault.share");
    return this.api.post<{ shared: true }>(`/vaults/${encodeURIComponent(vaultId)}/shares`, body);
  }

  revokeVaultShare(
    vaultId: string,
    body: VaultShareRevokeRequestDto,
  ): Promise<{ revoked: true }> {
    this.assertStrictWritePathCapability(body.encryptedPayload, "vault.revoke");
    for (const rotated of body.rotatedVaultKeys) {
      this.assertStrictWritePathCapability(rotated.encryptedVaultKey, "vault.revoke");
    }
    return this.api.post<{ revoked: true }>(
      `/vaults/${encodeURIComponent(vaultId)}/shares/revoke`,
      body,
    );
  }

  createCapsule(
    workspaceId: string,
    body: CapsuleCreateRequestDto,
  ): Promise<CapsuleMetadataDto> {
    this.assertStrictWritePathCapability(body.encryptedPayload, "capsule.create");
    this.assertStrictWritePathCapability(body.encryptedMetadata, "capsule.create");
    this.assertStrictWritePathCapability(body.ownerKeyWrap, "capsule.create");
    if (body.filePayload) {
      this.assertStrictWritePathCapability(body.filePayload, "capsule.create");
    }
    return this.api.post<CapsuleMetadataDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/capsules`,
      body,
    );
  }

  getOwnerCapsule(capsuleId: string): Promise<CapsuleOwnerDetailDto> {
    return this.api.get<CapsuleOwnerDetailDto>(
      `/capsules/${encodeURIComponent(capsuleId)}/owner`,
    );
  }

  updateCapsule(capsuleId: string, body: CapsuleUpdateRequestDto): Promise<CapsuleMetadataDto> {
    this.assertStrictWritePathCapability(body.encryptedPayload, "capsule.create");
    this.assertStrictWritePathCapability(body.encryptedMetadata, "capsule.create");
    this.assertStrictWritePathCapability(body.ownerKeyWrap, "capsule.create");
    if (body.filePayload) {
      this.assertStrictWritePathCapability(body.filePayload, "capsule.create");
    }
    return this.api.put<CapsuleMetadataDto>(
      `/capsules/${encodeURIComponent(capsuleId)}`,
      body,
    );
  }

  getCapsule(capsuleId: string): Promise<CapsuleMetadataDto> {
    return this.api.get<CapsuleMetadataDto>(`/capsules/${encodeURIComponent(capsuleId)}`);
  }

  openCapsule(
    capsuleId: string,
    options?: { password?: string; approvalToken?: string; guestSessionId?: string },
  ): Promise<CapsuleOpenResponseDto> {
    const body: Record<string, string> = {};
    if (options?.password) body.password = options.password;
    if (options?.approvalToken) body.approvalToken = options.approvalToken;
    if (options?.guestSessionId) body.guestSessionId = options.guestSessionId;
    return this.api.post<CapsuleOpenResponseDto>(
      `/capsules/${encodeURIComponent(capsuleId)}/open`,
      Object.keys(body).length > 0 ? body : {},
    );
  }

  revokeCapsule(capsuleId: string): Promise<{ revoked: true }> {
    return this.api.post<{ revoked: true }>(`/capsules/${encodeURIComponent(capsuleId)}/revoke`, {});
  }

  listCapsules(workspaceId: string, page = 1): Promise<CapsuleListResponseDto> {
    return this.api.get<CapsuleListResponseDto>(
      `/workspaces/${encodeURIComponent(workspaceId)}/capsules?page=${page}`,
    );
  }

  setCapsuleState(capsuleId: string, state: "active" | "inactive"): Promise<CapsuleMetadataDto> {
    return this.api.patch<CapsuleMetadataDto>(
      `/capsules/${encodeURIComponent(capsuleId)}/state`,
      { state },
    );
  }

  deleteCapsule(capsuleId: string): Promise<{ deleted: true }> {
    return this.api.delete<{ deleted: true }>(`/capsules/${encodeURIComponent(capsuleId)}`);
  }

  requestCapsuleApproval(
    capsuleId: string,
    input: { deviceLabel?: string; platform?: string; guestSessionId?: string },
  ): Promise<CapsuleApprovalStatusDto> {
    return this.api.post<CapsuleApprovalStatusDto>(
      `/capsules/${encodeURIComponent(capsuleId)}/approval-requests`,
      input,
    );
  }

  getCapsuleApprovalEligibility(capsuleId: string): Promise<CapsuleApprovalEligibilityDto> {
    return this.api.get<CapsuleApprovalEligibilityDto>(
      `/capsules/${encodeURIComponent(capsuleId)}/approval-eligibility`,
    );
  }

  getCapsuleApprovalStatus(
    requestId: string,
    options?: { guestSessionId?: string },
  ): Promise<CapsuleApprovalStatusDto> {
    const query = options?.guestSessionId
      ? `?guestSessionId=${encodeURIComponent(options.guestSessionId)}`
      : "";
    return this.api.get<CapsuleApprovalStatusDto>(
      `/capsule-approval-requests/${encodeURIComponent(requestId)}${query}`,
    );
  }

  listPendingCapsuleApprovals(): Promise<CapsuleApprovalListResponseDto> {
    return this.api.get<CapsuleApprovalListResponseDto>("/capsule-approval-requests");
  }

  resolveCapsuleApproval(
    requestId: string,
    decision: "approve" | "deny" | "blacklist",
  ): Promise<CapsuleApprovalResolveResponseDto> {
    return this.api.post<CapsuleApprovalResolveResponseDto>(
      `/capsule-approval-requests/${encodeURIComponent(requestId)}/resolve`,
      { decision },
    );
  }

  registerDevice(body: DeviceRegisterRequestDto): Promise<DeviceRegisterResponseDto> {
    return this.api.post<DeviceRegisterResponseDto>("/devices/register", body);
  }

  /** Read one device's approval request. The credential is not sent as a session bearer. */
  getDeviceApprovalStatus(
    deviceId: string,
    approvalStatusToken: string,
  ): Promise<DeviceApprovalStatusResponseDto> {
    return this.api.get<DeviceApprovalStatusResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/approval-status`,
      { headers: { [DEVICE_APPROVAL_STATUS_HEADER]: approvalStatusToken } },
    );
  }

  /** After a rejection, ask again and rotate the approval-status credential. */
  retryDeviceApproval(
    deviceId: string,
    approvalStatusToken: string,
  ): Promise<DeviceApprovalRetryResponseDto> {
    return this.api.post<DeviceApprovalRetryResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/approval-retry`,
      {},
      { headers: { [DEVICE_APPROVAL_STATUS_HEADER]: approvalStatusToken } },
    );
  }

  createDeviceBindChallenge(deviceId: string): Promise<DeviceBindChallengeResponseDto> {
    return this.api.post<DeviceBindChallengeResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/bind-challenge`,
      {},
    );
  }

  /** Attach the current session after a device-key or share-wrap signature. */
  bindDeviceSession(
    deviceId: string,
    body: DeviceBindSessionRequestDto,
  ): Promise<DeviceRegisterResponseDto> {
    return this.api.post<DeviceRegisterResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/bind-session`,
      body,
    );
  }

  /**
   * Replace lost device signing keys and demote to pending for another trusted
   * device to approve. Sole-device accounts get `DEVICE_REBIND_REQUIRES_RECOVERY`.
   */
  requestDeviceKeyRebind(
    deviceId: string,
    body: DeviceKeyRebindRequestDto,
  ): Promise<DeviceRegisterResponseDto> {
    return this.api.post<DeviceRegisterResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/request-key-rebind`,
      body,
    );
  }

  listDevices(currentFingerprint?: string): Promise<DeviceListResponseDto> {
    const query = currentFingerprint
      ? `?device_fingerprint=${encodeURIComponent(currentFingerprint)}`
      : "";
    return this.api.get<DeviceListResponseDto>(`/devices${query}`, {
      headers: currentFingerprint
        ? { "X-Device-Fingerprint": currentFingerprint }
        : undefined,
    });
  }

  getAccountRecoveryStatus(): Promise<AccountRecoveryStatusResponseDto> {
    return this.api.get<AccountRecoveryStatusResponseDto>("/account/recovery");
  }

  patchAccountRecoverySettings(
    body: AccountRecoverySettingsUpdateRequestDto,
    options?: { currentFingerprint?: string },
  ): Promise<AccountRecoveryStatusResponseDto> {
    const fingerprint = options?.currentFingerprint?.trim();
    return this.api.patch<AccountRecoveryStatusResponseDto>("/account/recovery/settings", body, {
      headers: fingerprint ? { "X-Device-Fingerprint": fingerprint } : undefined,
    });
  }

  enrollAccountRecoveryKey(
    body: AccountRecoveryKeyEnrollRequestDto,
  ): Promise<AccountRecoveryKeyEnrollResponseDto> {
    return this.api.post<AccountRecoveryKeyEnrollResponseDto>("/account/recovery/key/enroll", body);
  }

  rotateAccountRecoveryKey(
    body: AccountRecoveryKeyEnrollRequestDto,
  ): Promise<AccountRecoveryKeyEnrollResponseDto> {
    return this.api.post<AccountRecoveryKeyEnrollResponseDto>("/account/recovery/key/rotate", body);
  }

  /** Prove the recovery key. A pending device may call this before any wrap is readable. */
  proveAccountRecoveryKey(
    body: AccountRecoveryKeyProveRequestDto,
  ): Promise<AccountRecoveryKeyProveResponseDto> {
    return this.api.post<AccountRecoveryKeyProveResponseDto>("/account/recovery/key/prove", body);
  }

  ackAccountRecoveryKeyExport(): Promise<AccountRecoveryStatusResponseDto> {
    return this.api.post<AccountRecoveryStatusResponseDto>("/account/recovery/key/ack-export", {});
  }

  getAccountRecoveryKeyWrap(): Promise<AccountRecoveryKeyWrapResponseDto> {
    return this.api.get<AccountRecoveryKeyWrapResponseDto>("/account/recovery/key/wrap");
  }

  /** Ciphertext identity key for post-recovery local vault bundle bootstrap. */
  getAccountRecoveryIdentityEncryptedKey(): Promise<{ encrypted_private_key: EncryptedBlobDto }> {
    return this.api.get<{ encrypted_private_key: EncryptedBlobDto }>(
      "/account/recovery/identity-encrypted-key",
    );
  }

  patchDevice(deviceId: string, body: DevicePatchRequestDto): Promise<DevicePatchResponseDto> {
    return this.api.patch<DevicePatchResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}`,
      body,
    );
  }

  revokeDevice(
    deviceId: string,
    reason?: string,
    options?: { signOut?: boolean; callerDeviceId?: string },
  ): Promise<DeviceRevokeResponseDto> {
    const body: DeviceRevokeRequestDto = {};
    if (reason !== undefined) {
      body.reason = reason;
    }
    if (options?.signOut) {
      body.sign_out = true;
    }
    const headers =
      options?.callerDeviceId !== undefined
        ? { "X-Device-Id": options.callerDeviceId }
        : undefined;
    return this.api.post<DeviceRevokeResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/revoke`,
      body,
      headers ? { headers } : undefined,
    );
  }

  approveDevice(
    pendingDeviceId: string,
    approverDeviceId: string,
    shareDeliveryEnvelopeB64?: string,
    deviceShareB64?: string,
  ): Promise<DeviceRegisterResponseDto> {
    const body: { share_delivery_envelope?: string; device_share?: string } = {};
    if (shareDeliveryEnvelopeB64) {
      body.share_delivery_envelope = shareDeliveryEnvelopeB64;
    }
    if (deviceShareB64) {
      body.device_share = deviceShareB64;
    }
    return this.api.post<DeviceRegisterResponseDto>(
      `/devices/${encodeURIComponent(pendingDeviceId)}/approve`,
      body,
      { headers: { "X-Device-Id": approverDeviceId } },
    );
  }

  getDeviceShareDelivery(deviceId: string): Promise<{
    share_delivery_envelope: string | null;
    expires_at: string | null;
  }> {
    return this.api.get(
      `/devices/${encodeURIComponent(deviceId)}/share-delivery`,
    );
  }

  confirmDeviceShareDelivery(
    deviceId: string,
    deviceShareB64: string,
  ): Promise<DeviceRegisterResponseDto> {
    return this.api.post<DeviceRegisterResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/share-delivery/confirm`,
      { device_share: deviceShareB64 },
    );
  }

  rejectDevice(
    pendingDeviceId: string,
    approverDeviceId: string,
    reason?: string,
  ): Promise<DeviceRejectResponseDto> {
    return this.api.post<DeviceRejectResponseDto>(
      `/devices/${encodeURIComponent(pendingDeviceId)}/reject`,
      reason !== undefined ? { reason } : {},
      { headers: { "X-Device-Id": approverDeviceId } },
    );
  }

  blockDevice(
    pendingDeviceId: string,
    approverDeviceId: string,
    body: DeviceBlockRequestDto,
  ): Promise<DeviceBlockResponseDto> {
    return this.api.post<DeviceBlockResponseDto>(
      `/devices/${encodeURIComponent(pendingDeviceId)}/block`,
      body,
      { headers: { "X-Device-Id": approverDeviceId } },
    );
  }

  unblockDevice(
    deviceId: string,
    body?: DeviceUnblockRequestDto,
  ): Promise<DeviceUnblockResponseDto> {
    return this.api.post<DeviceUnblockResponseDto>(
      `/devices/${encodeURIComponent(deviceId)}/unblock`,
      body ?? {},
    );
  }

  private assertStrictWritePathCapability(
    blob: EncryptedBlobDto,
    operation: string,
  ): void {
    if (this.cryptoRolloutMode !== "strict") {
      return;
    }
    if (!isClientPqCapable(this.capabilities) || blob.crypto_version < 2) {
      throw new Error(
        `strict rollout mode requires PQ-capable client for ${operation}`,
      );
    }
  }
}

/** Public WebAuthn handoff. The request id is the secret; no extension bearer is sent. */
export function postPasskeyHandoffOptions(
  api: ApiClient,
  handoffId: string,
): Promise<PasskeyApprovalOptionsResponseDto> {
  return api.post<PasskeyApprovalOptionsResponseDto>(
    `/auth/passkey-device-approval/${encodeURIComponent(handoffId)}/options`,
    {},
  );
}

export function postPasskeyHandoffVerify(
  api: ApiClient,
  handoffId: string,
  body: PasskeyApprovalVerifyRequestDto,
): Promise<PasskeyApprovalVerifyResponseDto> {
  return api.post<PasskeyApprovalVerifyResponseDto>(
    `/auth/passkey-device-approval/${encodeURIComponent(handoffId)}/verify`,
    body,
  );
}

export function postPasskeyHandoffReject(
  api: ApiClient,
  handoffId: string,
): Promise<PasskeyHandoffResponseDto> {
  return api.post<PasskeyHandoffResponseDto>(
    `/auth/passkey-device-approval/${encodeURIComponent(handoffId)}/reject`,
    {},
  );
}

export function createCoreApiClient(
  baseUrl: string,
  accessToken: string,
  options?: CoreApiClientOptions,
): CoreApiClient {
  return new CoreApiClient(
    createBearerApiClient(baseUrl, accessToken, options?.defaultHeaders),
    options,
  );
}

/** @deprecated Prefer {@link CoreApiClient}; kept for existing app imports. */
export type CoreClient = CoreApiClient;
