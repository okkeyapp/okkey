import type { IncomingMessage } from "node:http";

import type { PlanFeature, PlanFeatureWriteDecision } from "@okkey/types";

import type { WorkspacePlanEntitlementSource } from "../plan-entitlements.ts";
import type { EmailTemplateService } from "../email/service.ts";
import type { HttpApp } from "../http.ts";
import type { QueryExecutor } from "../storage/postgres.ts";
import type { VaultsRepository, WorkspacesRepository } from "../storage/repositories.ts";
import type { CapsuleAccessSettingsProvider } from "../capsule/access-settings-provider.ts";
import type { FixedWindowCounterRedis } from "../storage/fixed-window-counter.ts";
import type { VaultSharingService } from "../vault-sharing/service.ts";
import type {
  PluginOutboundEmailMessage,
  PluginOutboundMailDeadLetteredEvent,
} from "./outbound-mail.ts";
import type { PluginConfig } from "./plugin-config.ts";
import type { CapsuleCrypto } from "../capsule/access-crypto.ts";
import type { ApiEnterprisePluginWorkerContext } from "./plugin-worker-context.ts";
import type { AuditEvent } from "./audit-events.ts";
import type {
  DevicePendingApprovalContext,
  DevicePendingApprovalDecision,
} from "./device-pending-approval.ts";
import type { TwoFactorEnrollmentPolicyContext } from "./two-factor-enrollment.ts";
import type {
  BeginExternalSignInInput,
  ExternalIdentity,
  ExternalIdentityBindingKey,
  ExternalSignInAuthState,
} from "./external-signin.ts";

/** Redis surface for fixed-window counters (and related enterprise rate limits). */
export type ApiEnterprisePluginRedis = FixedWindowCounterRedis;

export type {
  PluginOutboundEmailMessage,
  PluginOutboundMailDeadLetteredEvent,
  PluginConfig,
  CapsuleCrypto,
  ApiEnterprisePluginWorkerContext,
  AuditEvent,
  DevicePendingApprovalContext,
  DevicePendingApprovalDecision,
  TwoFactorEnrollmentPolicyContext,
  BeginExternalSignInInput,
  ExternalIdentity,
  ExternalIdentityBindingKey,
  ExternalSignInAuthState,
};
export type {
  AuditEventEmitter,
  AuditEventResult,
  AuditEventTarget,
  AuditEventType,
  AuditTargetType,
} from "./audit-events.ts";
export {
  AUDIT_EVENT_FORBIDDEN_FIELDS,
  AUDIT_EVENT_HOOK_TIMEOUT_MS,
  buildAuditEvent,
  createAuditEventEmitter,
  createNoopAuditEventEmitter,
} from "./audit-events.ts";
export {
  DEVICE_PENDING_APPROVAL_HOOK_TIMEOUT_MS,
  evaluateDevicePendingApprovalHooks,
  sanitizeDevicePendingApprovalUserAgent,
} from "./device-pending-approval.ts";
export {
  TWO_FACTOR_ENROLLMENT_POLICY_HOOK_TIMEOUT_MS,
  evaluateTwoFactorEnrollmentAllowed,
} from "./two-factor-enrollment.ts";
export {
  ExternalSignInError,
  beginExternalSignIn as runBeginExternalSignIn,
  externalIdentitiesShareBinding,
  externalIdentityBindingKey,
} from "./external-signin.ts";
export { buildPluginConfig } from "./plugin-config.ts";
export { createCapsuleCrypto } from "../capsule/access-crypto.ts";

export type ApiEnterprisePluginContext = {
  app: HttpApp;
  /**
   * Allowlisted non-secret config for plugins.
   * Does not include credentials, session secrets, or sealing keys.
   * Mutable license / deployment flags stay in sync via the setters below.
   */
  config: PluginConfig;
  /**
   * Bound capsule-access crypto (password / recipient / approval hashing).
   * Same algorithms historically keyed by `sessionSecret`; the secret is not exposed.
   */
  capsuleCrypto: CapsuleCrypto;
  /**
   * User id for a trusted device session.
   * An unbound or not-yet-trusted device does not resolve.
   */
  resolveUserId: (req: IncomingMessage) => Promise<string | null>;
  /**
   * User id for a full session whose device may be unbound or not trusted.
   * Same session acceptance as `GET /account/recovery`.
   * Does not replace `resolveUserId`.
   */
  resolveUserIdAllowUnboundDevice: (req: IncomingMessage) => Promise<string | null>;
  /**
   * Set `recovery_proved_at` on the caller's current full session.
   * Same update as `POST /account/recovery/key/prove`: the grant lasts until that
   * session's existing `expires_at`, the challenge is cleared, and other sessions
   * are left unchanged. `method` is a non-empty channel label and is not stored.
   * Returns false when the bearer session is missing, not a full session, or expired.
   */
  markSessionRecoveryProved: (
    req: IncomingMessage,
    input: { method: string },
  ) => Promise<boolean>;
  postgres: QueryExecutor & {
    transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  };
  redis?: ApiEnterprisePluginRedis;
  publicAppBaseUrl?: string;
  /** Effective public origin at send time (database, otherwise env). */
  resolvePublicAppBaseUrl?: () => Promise<string>;
  emailTemplates?: Pick<
    EmailTemplateService,
    | "sendWorkspaceInvite"
    | "sendDeviceRecoveryApprovalRequestBestEffort"
    | "sendContactRecoveryReleaseRequestBestEffort"
    | "sendTrustedContactInviteBestEffort"
  >;
  /** Same GeoIP pipeline as Phase 1 device approval list/email. */
  geoIp?: Pick<import("../capsule/geoip.ts").GeoIpLookup, "lookup">;
  repositories: {
    workspaces: Pick<
      WorkspacesRepository,
      "findById" | "hasAccess" | "create" | "countOwnedByUser" | "listByOwner" | "listAccessibleByUser"
    >;
    vaults?: Pick<
      VaultsRepository,
      | "findById"
      | "listAccessibleByWorkspace"
      | "listByWorkspace"
      | "canReadVault"
      | "canManageVaultSettings"
      | "create"
      | "updateMetadata"
      | "deleteById"
    >;
  };
  /** Core crypto / key services used by enterprise product orchestration. */
  services: {
    vaultSharingService?: VaultSharingService;
  };
  /**
   * Create/update gate for an enterprise-module feature.
   * Call this on POST, PUT, and PATCH. Do not call it on GET, list, or DELETE:
   * a lapsed plan keeps existing rows readable and deletable.
   * `allowed: false` with `PLAN_LICENSE_LAPSED` is HTTP 402. `PLAN_FEATURE_REQUIRED` is HTTP 403.
   * The deployment mode and whether modules are loaded come from API config, not from the caller.
   */
  assertEnterpriseModuleWrite(
    workspace: WorkspacePlanEntitlementSource,
    feature: PlanFeature,
  ): PlanFeatureWriteDecision;
  /**
   * Read gate for plan features (including `sso` / `scim` / `auditLog`).
   * Plugin SSO/SCIM routes must call this before acting. Same entitlement
   * resolution as Core (`hasPlanFeature` + deployment / license context).
   */
  hasPlanFeature(
    workspace: WorkspacePlanEntitlementSource,
    feature: PlanFeature,
  ): boolean;
  /**
   * AuthProvider feature interface: complete a verified external first factor.
   *
   * Plugin flow:
   * 1. Verify IdP assertion (OIDC/LDAP/SAML — plugin code, not Core).
   * 2. Resolve Core userId from plugin binding store keyed by issuer+subject
   *    (never by email; email is display-only on {@link ExternalIdentity}).
   * 3. Call this method with that userId + identity.
   *
   * Returns the same intermediate auth state as email confirm
   * (`authStateId` + `nextStep`: `two_factor` or `device_check`).
   * Never issues a Bearer session, skips 2FA, skips device check/approval,
   * or exposes vault key material. Binding storage remains a plugin concern.
   */
  beginExternalSignIn(input: BeginExternalSignInInput): Promise<ExternalSignInAuthState>;
  /**
   * Confirm or clear a verified enterprise license.
   * Default state is not licensed: optional modules stay off until the plugin
   * calls this with `verified: true` (at register/startup after verification,
   * and again whenever license state changes). `verified: false` turns modules
   * off again (invalid / missing license) without clearing the lapse flag.
   * Confirming `true` clears lapse. Does not log license contents.
   * On confirmed hosted mode, billing `plan_tier` drives entitlements instead;
   * still call this so probes and self-host fallback stay accurate.
   */
  setEnterpriseLicenseVerified(verified: boolean): void;
  /**
   * Record a license / SaaS subscription lapse (soft-lock). Independent of verification:
   * `lapsed: true` → paid-feature and growth reads stay allowed and create/update
   * return 402 `PLAN_LICENSE_LAPSED`, even when `setEnterpriseLicenseVerified(false)`
   * was also called for an expired license. Shared-vault item delete stays allowed.
   * Default `false` (fail-closed when an older plugin never calls this).
   * A later accepted check clears it via `lapsed: false` (or via verify `true`).
   * For never-verified / invalid licenses without a lapse report, leave this
   * false so modules stay fully off (403), not soft-locked.
   * Applies on self-host and on confirmed hosted (SaaS) mode — billing should
   * call this when a subscription is not renewed instead of relying on Free quotas.
   */
  setEnterpriseLicenseLapsed(lapsed: boolean): void;
  /**
   * Publish or clear the signed license end instant (ISO-8601).
   * On self-hosted this is the Enterprise updates-until date (pre-expiry banners).
   * Pass `null` to clear. Does not log license contents. Independent of
   * verify/lapse flags — call alongside them when the plugin re-reads the license.
   */
  setEnterpriseLicenseExpiresAt(expiresAtIso: string | null): void;
  /**
   * Self-hosted: report that this Enterprise build was released after updates-until.
   * Optional (duck-typed by the plugin). Default `false` when never called.
   * When `true`, Core keeps modules off (Free / 403), not soft-locked (402).
   * Confirming a verified license clears this flag.
   */
  setEnterpriseLicenseBuildPastUpdatesUntil(past: boolean): void;
  /**
   * Whether Core outbound mail is active (OTP / invites).
   * Uses verified database mail settings when present; otherwise env deliverability.
   * `EMAIL_PROVIDER=logger` is not deliverable unless DB SMTP was verified.
   * Does not expose SMTP credentials.
   */
  isOutboundMailActive(): Promise<boolean>;
  /**
   * Send mail through the same outbound sender and effective From as Core OTP / invite mail.
   * Bounded connect/send timeout; never accepts or returns SMTP credentials.
   * Per-plugin rate limits and recipient allowlist apply (instance users/admins
   * plus optional env allowlist). Policy failures throw `PluginOutboundMailError`.
   */
  sendOutboundEmail(message: PluginOutboundEmailMessage): Promise<void>;
  /**
   * Confirm or clear hosted (SaaS) deployment from a signed token issued by the
   * license server (one token for our hosting). Default `false`.
   * Hosted mode is effective only when `OKKEY_DEPLOYMENT_MODE` requests hosted
   * **and** this is `true`. Without confirmation the instance runs as
   * self-hosted (`plan_tier` ignored; license verify/lapse gates apply).
   * Call `true` after verifying the hosted token; call `false` when it lapses
   * or is absent so the instance falls back to self-hosted immediately.
   */
  setHostedDeploymentConfirmed(confirmed: boolean): void;
};

export interface ApiEnterprisePlugin {
  readonly id: string;
  register(ctx: ApiEnterprisePluginContext): void | Promise<void>;
  /**
   * Paid capsule access settings. Absent on open core.
   * Core calls this during create, update, and open.
   */
  capsuleAccessSettings?: CapsuleAccessSettingsProvider;
  /**
   * Optional. Fired after SMTP is enabled/tested successfully — the same moment
   * pending invitations are resent — so the plugin can flush pending outbound mail.
   * Backwards compatible: omit when unused.
   */
  onOutboundMailActivated?(): void | Promise<void>;
  /**
   * Optional. Fired by the email worker after a job enqueued via this plugin's
   * `sendOutboundEmail` is moved to the dead-letter list.
   * The worker does **not** call `register()`; use `ctx` (DB / logger / scoped
   * non-secret config) to react. Second arg is optional for older plugins.
   * Event never includes message body, SMTP passwords, or secret-bearing errors.
   * Hook errors must not crash the worker.
   */
  onOutboundMailDeadLettered?(
    event: PluginOutboundMailDeadLetteredEvent,
    ctx?: ApiEnterprisePluginWorkerContext,
  ): void | Promise<void>;
  /**
   * Optional. Fired when Core completes a security-relevant action (login,
   * device approval, member / vault access changes).
   * Event never includes passwords, codes, tokens, key shares, or record content —
   * only ids, types, result, and coarse request metadata.
   * Called fire-and-forget with a short timeout; hook errors must not affect
   * the request. Omit when unused (open core / older plugins).
   */
  onAuditEvent?(event: AuditEvent): void | Promise<void>;
  /**
   * Optional. Fired when a device registration would leave the device in
   * `pending_approval` ("Confirm this device").
   *
   * Return `{ approve: true, clientShare }` to ask Core to trust the device
   * through `approvePendingWithClientShare` (same audit / status side effects
   * as a successful client approval that stores share B on the pending row).
   * `clientShare` must be a base64 hybrid share-B envelope sealed to
   * `ctx.deviceShareWrap` (the pending device's wrap public keys from
   * registration). Core rejects reuse of the registration placeholder and
   * envelopes addressed to other wrap keys.
   *
   * Does not skip 2FA, master-password checks, or session issuance — only the
   * manual trust step. Without plugins, Core behaviour is unchanged.
   *
   * Fail closed: omit, return `{ approve: false }` / `undefined`, return
   * `{ approve: true }` without a usable `clientShare`, throw, or time out →
   * device stays pending. Timeout matches other plugin hooks (2s).
   */
  onDevicePendingApproval?(
    ctx: DevicePendingApprovalContext,
  ): DevicePendingApprovalDecision | void | Promise<DevicePendingApprovalDecision | void>;
  /**
   * Optional. Contributes whether TOTP / 2FA enrollment is allowed for the
   * current account on this deployment.
   *
   * Core consults this when building `GET /auth/two-factor/status` and exposes
   * the result as `enrollmentAllowed` (default `true` when no plugin implements
   * the hook, or when every hook returns `true` / `undefined`).
   *
   * Return `false` so clients hide enrollment UI (e.g. the post-login
   * "Add an authenticator app?" offer). This is a UI signal only: plugins that
   * forbid enrollment must still reject `POST /auth/two-factor/totp/enroll/*`
   * (and related routes) themselves. Omit when unused (open core / older plugins).
   *
   * Clients must read `enrollmentAllowed` from `GET /auth/two-factor/status` only
   * after a trusted device bind (`bind-session` / register); that route uses
   * `sessionIfDeviceTrusted` and returns 401 otherwise. Web fail-closes the
   * offer on status errors (does not treat 401 as "allowed").
   *
   * Fail open for the *plugin* signal evaluation: throw or timeout → treated as
   * allowed on the status payload. If any plugin returns `false`,
   * `enrollmentAllowed` is `false`. Timeout matches other plugin hooks (2s).
   */
  isTwoFactorEnrollmentAllowed?(
    ctx: TwoFactorEnrollmentPolicyContext,
  ): boolean | void | Promise<boolean | void>;
}
