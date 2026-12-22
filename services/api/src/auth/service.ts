import { createHash, randomBytes, randomInt } from "node:crypto";
import { generateEntityId } from "../entity-id.ts";
import type { ApiConfig } from "../config.ts";
import { effectiveDeploymentMode } from "../deployment-mode.ts";
import { loginVerifierMatches } from "../crypto/login-verifier.ts";
import { isOutboundEmailDeliverable, type EmailTemplateService } from "../email/service.ts";
import { buildAuditEvent, type AuditEventEmitter } from "../plugins/audit-events.ts";
import {
  ExternalSignInError,
  externalIdentityBindingKey,
  type BeginExternalSignInInput,
  type ExternalSignInAuthState,
} from "../plugins/external-signin.ts";
import { incrementFixedWindow } from "../storage/fixed-window-counter.ts";
import type { UserRecord, UsersRepository } from "../storage/repositories.ts";

/** 128-bit CSPRNG hex id for intermediate auth states (not a snowflake entity id). */
export function generateAuthStateId(): string {
  return randomBytes(16).toString("hex");
}

interface AuthChallenge {
  id: string;
  email: string;
  codeHash: string;
  attemptsLeft: number;
  expiresAt: string;
  resendAvailableAt: string;
  createdAt: string;
}

export interface AuthStatePayload {
  id: string;
  email: string;
  userId: string | null;
  createdAt: string;
  /** Email challenge done; session requires TOTP or backup code first */
  pendingTwoFactor?: boolean;
  /**
   * SHA-256 hex of a workspace invite token that authorized skipping email OTP.
   * Consumed atomically during `register/complete` in the same DB transaction.
   * Never log this value.
   */
  inviteTokenHash?: string;
}

/** Soft invite lookup used to decide whether registration may skip email OTP. */
export type InviteRegistrationLookup =
  | { outcome: "not_found" }
  | { outcome: "expired" }
  | { outcome: "revoked" }
  | { outcome: "used" }
  | { outcome: "email_mismatch" }
  | { outcome: "valid"; tokenHash: string };

export class AuthError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface AuthServiceDeps {
  redis: {
    setWithTtl(key: string, value: string, ttlSeconds: number): Promise<void>;
    /** Atomic SET NX + EX; true when this caller created the key. */
    setIfNotExistsWithTtl(
      key: string,
      value: string,
      ttlSeconds: number,
    ): Promise<boolean>;
    get(key: string): Promise<string | null>;
    del(key: string): Promise<number>;
    incr(key: string): Promise<number>;
    expire(key: string, seconds: number): Promise<boolean>;
    ttl(key: string): Promise<number>;
  };
  users: Pick<UsersRepository, "findByEmail" | "isTwoFactorEnabled" | "hasAnyUsers"> & {
    /** Required for external IdP first-factor; optional for email-only paths. */
    findById?(id: string): Promise<UserRecord | null>;
    findLoginVerifierByEmail?(email: string): Promise<{
      userId: string;
      verifier: Uint8Array | null;
      salt: Uint8Array | null;
    } | null>;
  };
  emailTemplates: Pick<EmailTemplateService, "sendAuthEmailCode">;
  config: ApiConfig;
  /**
   * When set (self-host Mail settings), OTP is offered only while SMTP is verified.
   * Defaults to env-based {@link isOutboundEmailDeliverable}.
   */
  resolveEmailDeliverable?: () => Promise<boolean>;
  /**
   * When set, called for emails that are not yet registered and did not skip via
   * a valid invite link. Return false to reject open registration (e.g. invite-only).
   * Existing users always continue the login path.
   */
  resolveRegistrationAllowed?: (email: string) => Promise<boolean>;
  /**
   * Soft invite lookup for registration OTP skip. Unknown tokens must return
   * `not_found` so callers keep the emailed-code path (never silently skip).
   * Checked before {@link resolveRegistrationAllowed} so invite_only + valid
   * invite link still registers.
   */
  resolveInviteRegistration?: (
    rawToken: string,
    email: string,
  ) => Promise<InviteRegistrationLookup>;
  /**
   * Self-hosted gate for existing users: return false when the account is blocked
   * or not a member of the instance workspace. Fail-closed login denial.
   */
  resolveInstanceLoginAllowed?: (userId: string) => Promise<boolean>;
  /**
   * Self-hosted email-invite path: return the SHA-256 hex of the single pending
   * invitation to the instance workspace for this email, or null when none / ambiguous.
   * Used by OTP verify so register/complete can consume the invite without the link.
   */
  resolvePendingInstanceInviteTokenHash?: (email: string) => Promise<string | null>;
  now?: () => Date;
  generateCode?: () => string;
  /** Challenge / other snowflake ids. */
  generateId?: () => string;
  /** Intermediate auth_state_id (defaults to 128-bit CSPRNG hex). */
  generateAuthStateId?: () => string;
  /** Optional security audit hook (enterprise plugin). */
  auditEvents?: AuditEventEmitter;
}

export interface EmailStartInput {
  email: string;
  locale?: string;
  /** Raw `Accept-Language` request header */
  acceptLanguage?: string;
  requestIp: string;
  client?: string | null;
  /**
   * Raw workspace invite token from `/invite/:token`. When valid for a new user,
   * registration skips the emailed code. Never log this value.
   */
  inviteToken?: string;
}

export interface EmailStartResult {
  challengeId: string;
  expiresAt: string;
  resendAvailableAt: string;
  /**
   * When true (self-hosted empty catalog, exclusive claim), skip OTP and register
   * with `authStateId`. Normal email OTP resumes once any user exists, on saas,
   * or when another first-run claim is already held.
   */
  bootstrapRequired?: boolean;
  /**
   * When true, a valid one-time invite authorized registration without an email code.
   * The invite is consumed later in the same transaction as account creation.
   */
  inviteRegistration?: boolean;
  authStateId?: string;
  nextStep?: "registration";
  /**
   * False only when this instance accepts a master-password login proof
   * (self-hosted and outbound mail is not deliverable). Otherwise true,
   * including SaaS, so clients keep the emailed-code step.
   */
  emailDeliverable: boolean;
}

export interface EmailResendInput {
  challengeId: string;
  locale?: string;
  acceptLanguage?: string;
  requestIp: string;
}

export interface EmailConfirmInput {
  challengeId: string;
  code: string;
  requestIp: string;
  /** Truncated User-Agent for audit metadata only. */
  client?: string | null;
}

export interface EmailConfirmResult {
  authStateId: string;
  userExists: boolean;
  nextStep: "registration" | "device_check" | "two_factor";
}

export interface MasterPasswordLoginInput {
  email: string;
  /** 32-byte login key. Not the master password and not password share C. */
  loginKey: Uint8Array;
  requestIp: string;
  /** Truncated User-Agent for audit metadata only. */
  client?: string | null;
}

/**
 * Self-host without deliverable outbound mail may accept a login-key proof.
 * SaaS and any instance that can send mail keep the emailed code.
 */
export function isMasterPasswordLoginEnabled(config: ApiConfig): boolean {
  return effectiveDeploymentMode(config) === "self_hosted" && !isOutboundEmailDeliverable(config);
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function createCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

function hashCode(challengeId: string, code: string): string {
  return createHash("sha256")
    .update(`${challengeId}:${code}`)
    .digest("hex");
}

function challengeKey(id: string): string {
  return `auth:challenge:${id}`;
}

/**
 * Maps normalized email → active challenge id (same TTL as challenge).
 * Restart reuses the challenge while remaining TTL exceeds the resend cooldown;
 * near expiry mints a fresh challenge and sends a new email.
 */
function emailActiveChallengeKey(email: string): string {
  return `auth:email:active-challenge:${email}`;
}

/**
 * Exclusive claim for self-host empty-catalog registration (value = normalized email).
 * TTL matches registration auth-state so an abandoned first-run can be retried later.
 */
function firstUserBootstrapClaimKey(): string {
  return "auth:bootstrap:first-user";
}

export function authStateRedisKey(id: string): string {
  return `auth:state:${id}`;
}

export class AuthService {
  private readonly redis: AuthServiceDeps["redis"];
  private readonly users: AuthServiceDeps["users"];
  private readonly emailTemplates: Pick<EmailTemplateService, "sendAuthEmailCode">;
  private readonly config: ApiConfig;
  private readonly resolveEmailDeliverable?: () => Promise<boolean>;
  private readonly resolveRegistrationAllowed?: (email: string) => Promise<boolean>;
  private readonly resolveInviteRegistration?: AuthServiceDeps["resolveInviteRegistration"];
  private readonly resolveInstanceLoginAllowed?: (userId: string) => Promise<boolean>;
  private readonly resolvePendingInstanceInviteTokenHash?: (
    email: string,
  ) => Promise<string | null>;
  private readonly now: () => Date;
  private readonly generateCode: () => string;
  private readonly generateId: () => string;
  private readonly generateAuthStateIdFn: () => string;
  private readonly auditEvents?: AuditEventEmitter;

  constructor(deps: AuthServiceDeps) {
    this.redis = deps.redis;
    this.users = deps.users;
    this.emailTemplates = deps.emailTemplates;
    this.config = deps.config;
    this.resolveEmailDeliverable = deps.resolveEmailDeliverable;
    this.resolveRegistrationAllowed = deps.resolveRegistrationAllowed;
    this.resolveInviteRegistration = deps.resolveInviteRegistration;
    this.resolveInstanceLoginAllowed = deps.resolveInstanceLoginAllowed;
    this.resolvePendingInstanceInviteTokenHash = deps.resolvePendingInstanceInviteTokenHash;
    this.now = deps.now ?? (() => new Date());
    this.generateCode = deps.generateCode ?? createCode;
    this.generateId = deps.generateId ?? generateEntityId;
    this.generateAuthStateIdFn = deps.generateAuthStateId ?? generateAuthStateId;
    this.auditEvents = deps.auditEvents;
  }

  private emitLoginFailure(input: {
    actorId?: string | null;
    ip?: string | null;
    client?: string | null;
  }): void {
    this.auditEvents?.emit(
      buildAuditEvent({
        type: "auth.login",
        actorId: input.actorId ?? null,
        target: input.actorId ? { id: input.actorId, type: "user" } : null,
        result: "failure",
        ip: input.ip,
        client: input.client,
        now: this.now,
      }),
    );
  }

  private async assertInstanceLoginAllowed(
    userId: string,
    context: { ip?: string | null; client?: string | null } = {},
  ): Promise<void> {
    if (!this.resolveInstanceLoginAllowed) {
      return;
    }
    const allowed = await this.resolveInstanceLoginAllowed(userId);
    if (!allowed) {
      this.emitLoginFailure({ actorId: userId, ip: context.ip, client: context.client });
      throw new AuthError(
        "ACCOUNT_BLOCKED",
        403,
        "account access to this instance has been revoked",
      );
    }
  }

  async startEmailLogin(input: EmailStartInput): Promise<EmailStartResult> {
    const email = normalizeEmail(input.email);
    if (!isValidEmail(email)) {
      throw new AuthError("AUTH_EMAIL_INVALID", 400, "invalid email");
    }

    // First-run self-host registration is gated by the setup wizard (setup code),
    // not by skipping OTP from email start. Empty-catalog claim lives in SetupService.
    //
    // Invite-link skip runs before invite_only / empty-catalog gates: link invites have
    // no email row, so hasPendingInvitation(email) would otherwise 403 REGISTRATION_INVITE_ONLY.
    // Valid one-time invite → skip emailed code for new accounts only.
    // Unknown tokens fall through; expired/used/revoked/wrong-email error clearly.
    const inviteSkip = await this.tryInviteRegistrationSkip(email, input.inviteToken);
    if (inviteSkip) {
      await this.consumeStartRateLimits(email, input.requestIp);
      const authStateId = await this.createRegistrationAuthState(email, inviteSkip.tokenHash);
      const now = this.now();
      const expiresAt = new Date(
        now.getTime() + this.config.registrationAuthStateTtlSeconds * 1000,
      ).toISOString();
      return {
        challengeId: "",
        expiresAt,
        resendAvailableAt: expiresAt,
        inviteRegistration: true,
        authStateId,
        nextStep: "registration",
        emailDeliverable: await this.emailDeliverable(),
      };
    }

    const existingUser = await this.users.findByEmail(email);
    if (existingUser) {
      await this.assertInstanceLoginAllowed(existingUser.id, {
        ip: input.requestIp,
        client: input.client,
      });
    }
    if (!existingUser && this.resolveRegistrationAllowed) {
      const allowed = await this.resolveRegistrationAllowed(email);
      if (!allowed) {
        const empty = !(await this.users.hasAnyUsers());
        if (empty && effectiveDeploymentMode(this.config) === "self_hosted") {
          throw new AuthError(
            "SETUP_REQUIRED",
            403,
            "complete first-run setup before registering",
          );
        }
        throw new AuthError(
          "REGISTRATION_INVITE_ONLY",
          403,
          "registration requires an invitation",
        );
      }
    }

    const mappedId = await this.redis.get(emailActiveChallengeKey(email));
    if (mappedId) {
      const existing = await this.peekValidChallenge(mappedId);
      if (existing && existing.email === email) {
        const remainingSeconds = Math.floor(
          (new Date(existing.expiresAt).getTime() - this.now().getTime()) / 1000,
        );
        // Reuse only while enough TTL remains; near expiry → mint + email below.
        if (remainingSeconds > this.config.authResendCooldownSeconds) {
          return {
            challengeId: existing.id,
            expiresAt: existing.expiresAt,
            resendAvailableAt: existing.resendAvailableAt,
            emailDeliverable: await this.emailDeliverable(),
          };
        }
        await this.redis.del(challengeKey(existing.id));
      }
      await this.redis.del(emailActiveChallengeKey(email));
    }

    await this.consumeStartRateLimits(email, input.requestIp);

    const now = this.now();
    const challengeId = this.generateId();
    const code = this.generateCode();
    const challenge: AuthChallenge = {
      id: challengeId,
      email,
      codeHash: hashCode(challengeId, code),
      attemptsLeft: this.config.authCodeMaxAttempts,
      expiresAt: new Date(
        now.getTime() + this.config.authCodeTtlSeconds * 1000,
      ).toISOString(),
      resendAvailableAt: new Date(
        now.getTime() + this.config.authResendCooldownSeconds * 1000,
      ).toISOString(),
      createdAt: now.toISOString(),
    };

    await this.redis.setWithTtl(
      challengeKey(challengeId),
      JSON.stringify(challenge),
      this.config.authCodeTtlSeconds,
    );
    await this.redis.setWithTtl(
      emailActiveChallengeKey(email),
      challengeId,
      this.config.authCodeTtlSeconds,
    );

    const deliverable = await this.emailDeliverable();
    await this.dispatchAuthEmailCode({
      email,
      code,
      locale: input.locale,
      acceptLanguage: input.acceptLanguage,
    });

    return {
      challengeId,
      expiresAt: challenge.expiresAt,
      resendAvailableAt: challenge.resendAvailableAt,
      emailDeliverable: deliverable,
    };
  }

  async resendEmailCode(input: EmailResendInput): Promise<EmailStartResult> {
    await this.consumeRateLimit(
      `auth:rate:resend:ip:${input.requestIp}`,
      this.config.authRateLimitResendPerIp,
      this.config.authRateLimitWindowSeconds,
    );

    const challenge = await this.loadChallenge(input.challengeId);
    const now = this.now();
    const resendAvailableAt = new Date(challenge.resendAvailableAt);
    if (now.getTime() < resendAvailableAt.getTime()) {
      const retryAfterSeconds = Math.ceil(
        (resendAvailableAt.getTime() - now.getTime()) / 1000,
      );
      throw new AuthError(
        "AUTH_RESEND_TOO_EARLY",
        429,
        "resend cooldown active",
        { retryAfterSeconds },
      );
    }

    const code = this.generateCode();
    const updated: AuthChallenge = {
      ...challenge,
      codeHash: hashCode(challenge.id, code),
      expiresAt: new Date(
        now.getTime() + this.config.authCodeTtlSeconds * 1000,
      ).toISOString(),
      resendAvailableAt: new Date(
        now.getTime() + this.config.authResendCooldownSeconds * 1000,
      ).toISOString(),
    };

    await this.redis.setWithTtl(
      challengeKey(challenge.id),
      JSON.stringify(updated),
      this.config.authCodeTtlSeconds,
    );
    await this.redis.setWithTtl(
      emailActiveChallengeKey(updated.email),
      updated.id,
      this.config.authCodeTtlSeconds,
    );

    const deliverable = await this.emailDeliverable();
    await this.dispatchAuthEmailCode({
      email: updated.email,
      code,
      locale: input.locale,
      acceptLanguage: input.acceptLanguage,
    });

    return {
      challengeId: updated.id,
      expiresAt: updated.expiresAt,
      resendAvailableAt: updated.resendAvailableAt,
      emailDeliverable: deliverable,
    };
  }

  /**
   * Hand the code to the mail pipeline.
   * When outbound SMTP is inactive the worker logs it and does not send.
   * SaaS always reports mail as deliverable, so this stays a normal send.
   */
  private async dispatchAuthEmailCode(input: {
    email: string;
    code: string;
    locale?: string;
    acceptLanguage?: string;
  }): Promise<void> {
    const account = await this.users.findByEmail(input.email);
    await this.emailTemplates.sendAuthEmailCode({
      to: input.email,
      localeHints: {
        userLocale: account?.locale ?? null,
        explicitLocale: input.locale,
        acceptLanguage: input.acceptLanguage,
      },
      variables: {
        code: input.code,
        ttlSeconds: this.config.authCodeTtlSeconds,
        purpose: account ? "sign_in" : "registration",
      },
    });
  }

  /**
   * First factor when outbound email cannot deliver a code.
   * Returns the same auth state as email confirm (device check or TOTP).
   * Does not create a session and does not trust a device.
   */
  async loginWithMasterPasswordProof(
    input: MasterPasswordLoginInput,
  ): Promise<EmailConfirmResult> {
    const email = normalizeEmail(input.email);
    if (!isValidEmail(email)) {
      throw new AuthError("AUTH_EMAIL_INVALID", 400, "invalid email");
    }

    await this.consumeRateLimit(
      `auth:rate:login-key:email:${email}`,
      this.config.authRateLimitLoginKeyPerEmail,
      this.config.authRateLimitWindowSeconds,
    );
    await this.consumeRateLimit(
      `auth:rate:login-key:ip:${input.requestIp}`,
      this.config.authRateLimitLoginKeyPerIp,
      this.config.authRateLimitWindowSeconds,
    );

    if (await this.emailDeliverable()) {
      throw new AuthError("AUTH_EMAIL_CODE_REQUIRED", 403, "email code required");
    }

    const lookup = this.users.findLoginVerifierByEmail
      ? await this.users.findLoginVerifierByEmail(email)
      : null;
    const enrolled = Boolean(lookup?.verifier && lookup.salt);
    const matches = loginVerifierMatches(
      input.loginKey,
      enrolled ? lookup!.salt : null,
      enrolled ? lookup!.verifier : null,
    );
    if (!lookup || !enrolled || !matches) {
      this.emitLoginFailure({
        actorId: lookup?.userId ?? null,
        ip: input.requestIp,
        client: input.client,
      });
      throw new AuthError("AUTH_LOGIN_FAILED", 401, "sign-in failed");
    }

    await this.assertInstanceLoginAllowed(lookup.userId, {
      ip: input.requestIp,
      client: input.client,
    });

    const pendingTwoFactor = await this.users.isTwoFactorEnabled(lookup.userId);
    const created = await this.createAuthStateForExistingUser({
      email,
      userId: lookup.userId,
      pendingTwoFactor,
    });
    return {
      authStateId: created.authStateId,
      userExists: true,
      nextStep: created.nextStep,
    };
  }

  private async emailDeliverable(): Promise<boolean> {
    if (effectiveDeploymentMode(this.config) !== "self_hosted") {
      return true;
    }
    if (this.resolveEmailDeliverable) {
      return this.resolveEmailDeliverable();
    }
    return isOutboundEmailDeliverable(this.config);
  }

  async confirmEmailCode(input: EmailConfirmInput): Promise<EmailConfirmResult> {
    await this.consumeRateLimit(
      `auth:rate:confirm:ip:${input.requestIp}`,
      this.config.authRateLimitConfirmPerIp,
      this.config.authRateLimitWindowSeconds,
    );

    const challenge = await this.loadChallenge(input.challengeId);
    const auditActorId = (await this.users.findByEmail(challenge.email))?.id ?? null;
    if (!/^\d{6}$/.test(input.code)) {
      this.emitLoginFailure({
        actorId: auditActorId,
        ip: input.requestIp,
        client: input.client,
      });
      throw new AuthError("AUTH_CODE_INVALID", 400, "invalid code");
    }

    if (challenge.attemptsLeft <= 0) {
      this.emitLoginFailure({
        actorId: auditActorId,
        ip: input.requestIp,
        client: input.client,
      });
      throw new AuthError(
        "AUTH_CODE_ATTEMPTS_EXCEEDED",
        429,
        "code attempts exceeded",
      );
    }

    const isMatch = challenge.codeHash === hashCode(challenge.id, input.code);
    if (!isMatch) {
      const attemptsLeft = challenge.attemptsLeft - 1;
      const updated: AuthChallenge = {
        ...challenge,
        attemptsLeft,
      };
      const ttlBad = ttlSecondsUntil(updated.expiresAt, this.now());
      await this.redis.setWithTtl(challengeKey(challenge.id), JSON.stringify(updated), ttlBad);
      await this.redis.setWithTtl(emailActiveChallengeKey(challenge.email), challenge.id, ttlBad);
      this.emitLoginFailure({
        actorId: auditActorId,
        ip: input.requestIp,
        client: input.client,
      });
      if (attemptsLeft <= 0) {
        await this.redis.del(challengeKey(challenge.id));
        await this.redis.del(emailActiveChallengeKey(challenge.email));
        throw new AuthError(
          "AUTH_CODE_ATTEMPTS_EXCEEDED",
          429,
          "code attempts exceeded",
        );
      }
      throw new AuthError("AUTH_CODE_INVALID", 400, "invalid code", {
        attemptsLeft,
      });
    }

    await this.redis.del(challengeKey(challenge.id));
    await this.redis.del(emailActiveChallengeKey(challenge.email));

    const existingUser: UserRecord | null = await this.users.findByEmail(
      challenge.email,
    );
    if (!existingUser) {
      let inviteTokenHash: string | undefined;
      if (effectiveDeploymentMode(this.config) === "self_hosted") {
        const hash = this.resolvePendingInstanceInviteTokenHash
          ? await this.resolvePendingInstanceInviteTokenHash(challenge.email)
          : null;
        if (!hash) {
          throw new AuthError(
            "REGISTRATION_INVITE_REQUIRED",
            403,
            "registration requires an invitation to the instance workspace",
          );
        }
        inviteTokenHash = hash;
      }
      const authStateId = await this.createRegistrationAuthState(
        challenge.email,
        inviteTokenHash,
      );
      return {
        authStateId,
        userExists: false,
        nextStep: "registration",
      };
    }

    await this.assertInstanceLoginAllowed(existingUser.id, {
      ip: input.requestIp,
      client: input.client,
    });

    const pendingTwoFactor = await this.users.isTwoFactorEnabled(existingUser.id);
    const authState: AuthStatePayload = {
      id: this.generateAuthStateIdFn(),
      email: challenge.email,
      userId: existingUser.id,
      createdAt: this.now().toISOString(),
      ...(pendingTwoFactor ? { pendingTwoFactor: true } : {}),
    };
    const authStateTtlSeconds = pendingTwoFactor
      ? this.config.authPendingTwoFactorTtlSeconds
      : this.config.authCodeTtlSeconds;
    await this.redis.setWithTtl(
      authStateRedisKey(authState.id),
      JSON.stringify(authState),
      authStateTtlSeconds,
    );

    return {
      authStateId: authState.id,
      userExists: true,
      nextStep: pendingTwoFactor ? "two_factor" : "device_check",
    };
  }

  /**
   * Exclusive claim for self-host empty-catalog first registration.
   * Used by the setup wizard. Concurrent callers: only one email holds the claim.
   */
  async claimEmptyCatalogBootstrap(email: string): Promise<boolean> {
    if (effectiveDeploymentMode(this.config) !== "self_hosted") {
      return false;
    }
    if (await this.users.hasAnyUsers()) {
      return false;
    }

    const normalized = normalizeEmail(email);
    const claimKey = firstUserBootstrapClaimKey();
    const ttlSeconds = this.config.registrationAuthStateTtlSeconds;
    const claimed = await this.redis.setIfNotExistsWithTtl(claimKey, normalized, ttlSeconds);
    if (claimed) {
      return true;
    }

    // Idempotent retry for the same email that already holds the claim.
    const holder = await this.redis.get(claimKey);
    return holder === normalized;
  }

  /** Mint Redis auth state for registration (email already trusted — OTP confirm or setup). */
  async createRegistrationAuthStateForTrustedEmail(email: string): Promise<string> {
    return this.createRegistrationAuthState(normalizeEmail(email));
  }

  /**
   * When `inviteToken` authorizes registration without OTP, returns its hash.
   * Returns null to keep the emailed-code path (missing resolver, existing user,
   * or unknown token). Throws for expired / used / revoked / wrong-email invites.
   */
  private async tryInviteRegistrationSkip(
    email: string,
    inviteToken: string | undefined,
  ): Promise<{ tokenHash: string } | null> {
    const raw = inviteToken?.trim() ?? "";
    if (!raw || !this.resolveInviteRegistration) {
      return null;
    }
    // Existing accounts always keep the normal first-factor path.
    if (await this.users.findByEmail(email)) {
      return null;
    }
    const resolved = await this.resolveInviteRegistration(raw, email);
    switch (resolved.outcome) {
      case "valid":
        return { tokenHash: resolved.tokenHash };
      case "not_found":
        // Invalid link: never skip OTP; continue with emailed code.
        return null;
      case "expired":
        throw new AuthError("INVITE_EXPIRED", 410, "invitation expired");
      case "revoked":
        throw new AuthError("INVITE_REVOKED", 410, "invitation revoked");
      case "used":
        throw new AuthError("INVITE_USED", 409, "invitation already used");
      case "email_mismatch":
        throw new AuthError(
          "INVITE_EMAIL_MISMATCH",
          403,
          "email does not match this invitation",
        );
      default: {
        const _exhaustive: never = resolved;
        return _exhaustive;
      }
    }
  }

  /** Mint Redis auth state for registration (email already trusted — OTP, first-run, or invite). */
  private async createRegistrationAuthState(
    email: string,
    inviteTokenHash?: string,
  ): Promise<string> {
    const authState: AuthStatePayload = {
      id: this.generateAuthStateIdFn(),
      email,
      userId: null,
      createdAt: this.now().toISOString(),
      ...(inviteTokenHash ? { inviteTokenHash } : {}),
    };
    await this.redis.setWithTtl(
      authStateRedisKey(authState.id),
      JSON.stringify(authState),
      this.config.registrationAuthStateTtlSeconds,
    );
    return authState.id;
  }

  /**
   * Create intermediate auth state after a verified first-factor proof (e.g. WebAuthn).
   * Mirrors the post-confirm branch for an existing user.
   */
  async createAuthStateForExistingUser(params: {
    email: string;
    userId: string;
    pendingTwoFactor: boolean;
    requestIp?: string | null;
    client?: string | null;
  }): Promise<{ authStateId: string; nextStep: "device_check" | "two_factor" }> {
    await this.assertInstanceLoginAllowed(params.userId, {
      ip: params.requestIp,
      client: params.client,
    });
    const authState: AuthStatePayload = {
      id: this.generateAuthStateIdFn(),
      email: params.email,
      userId: params.userId,
      createdAt: this.now().toISOString(),
      ...(params.pendingTwoFactor ? { pendingTwoFactor: true } : {}),
    };
    const authStateTtlSeconds = params.pendingTwoFactor
      ? this.config.authPendingTwoFactorTtlSeconds
      : this.config.authCodeTtlSeconds;
    await this.redis.setWithTtl(
      authStateRedisKey(authState.id),
      JSON.stringify(authState),
      authStateTtlSeconds,
    );
    return {
      authStateId: authState.id,
      nextStep: params.pendingTwoFactor ? "two_factor" : "device_check",
    };
  }

  /**
   * External IdP first factor (AuthProvider / SSO plugin).
   *
   * Plugin resolves Core `userId` from its own issuer+subject binding store, then
   * calls this. Core returns the same intermediate auth state as email confirm
   * (`device_check` or `two_factor`). Does not issue a Bearer, skip 2FA, skip
   * device check, or touch vault key material. `identity.email` is display-only
   * and is never used to select or rebind the account.
   */
  async beginExternalSignIn(input: BeginExternalSignInInput): Promise<ExternalSignInAuthState> {
    externalIdentityBindingKey(input.identity);
    const userId = typeof input.userId === "string" ? input.userId.trim() : "";
    if (!userId) {
      throw new ExternalSignInError(
        "EXTERNAL_SIGNIN_USER_REQUIRED",
        400,
        "external sign-in requires a bound user id",
      );
    }
    if (!this.users.findById) {
      throw new ExternalSignInError(
        "EXTERNAL_SIGNIN_UNAVAILABLE",
        503,
        "external sign-in is unavailable",
      );
    }
    const user = await this.users.findById(userId);
    if (!user) {
      throw new ExternalSignInError("USER_NOT_FOUND", 404, "user not found");
    }
    // Account email comes from Core storage — never from the IdP display attribute.
    const pendingTwoFactor = await this.users.isTwoFactorEnabled(user.id);
    const created = await this.createAuthStateForExistingUser({
      email: user.email,
      userId: user.id,
      pendingTwoFactor,
    });
    return {
      authStateId: created.authStateId,
      nextStep: created.nextStep,
      userExists: true,
    };
  }

  private async peekValidChallenge(challengeId: string): Promise<AuthChallenge | null> {
    const raw = await this.redis.get(challengeKey(challengeId));
    if (!raw) {
      return null;
    }
    const challenge = JSON.parse(raw) as AuthChallenge;
    const now = this.now();
    if (now.getTime() > new Date(challenge.expiresAt).getTime()) {
      await this.redis.del(challengeKey(challengeId));
      await this.redis.del(emailActiveChallengeKey(challenge.email));
      return null;
    }
    if (challenge.attemptsLeft <= 0) {
      await this.redis.del(challengeKey(challengeId));
      await this.redis.del(emailActiveChallengeKey(challenge.email));
      return null;
    }
    return challenge;
  }

  private async loadChallenge(challengeId: string): Promise<AuthChallenge> {
    const challenge = await this.peekValidChallenge(challengeId);
    if (!challenge) {
      throw new AuthError("AUTH_CODE_EXPIRED", 400, "auth code expired");
    }
    return challenge;
  }

  private async consumeStartRateLimits(
    email: string,
    requestIp: string,
  ): Promise<void> {
    await this.consumeRateLimit(
      `auth:rate:start:email:${email}`,
      this.config.authRateLimitStartPerEmail,
      this.config.authRateLimitWindowSeconds,
    );
    await this.consumeRateLimit(
      `auth:rate:start:ip:${requestIp}`,
      this.config.authRateLimitStartPerIp,
      this.config.authRateLimitWindowSeconds,
    );
  }

  private async consumeRateLimit(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<void> {
    const count = await incrementFixedWindow(this.redis, key, windowSeconds);
    if (count > limit) {
      throw new AuthError("AUTH_RATE_LIMITED", 429, "rate limited");
    }
  }

  /** Used by registration flow; returns null if missing or expired. */
  async readAuthState(authStateId: string): Promise<AuthStatePayload | null> {
    const raw = await this.redis.get(authStateRedisKey(authStateId));
    if (!raw) {
      return null;
    }
    try {
      return JSON.parse(raw) as AuthStatePayload;
    } catch {
      return null;
    }
  }

  async removeAuthState(authStateId: string): Promise<void> {
    await this.redis.del(authStateRedisKey(authStateId));
  }
}

function ttlSecondsUntil(isoDate: string, now: Date): number {
  const expiresAtMs = new Date(isoDate).getTime();
  return Math.max(1, Math.ceil((expiresAtMs - now.getTime()) / 1000));
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
