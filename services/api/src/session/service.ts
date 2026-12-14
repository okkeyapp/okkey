import { createHash, randomBytes } from "node:crypto";
import type { ApiConfig } from "../config.ts";
import type { SessionsRepository } from "../storage/repositories.ts";
import {
  isFullSessionScope,
  SESSION_SCOPE_FULL,
  type SessionScope,
} from "./scopes.ts";

export class SessionServiceError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface CreateSessionOptions {
  /** Defaults to `config.sessionTtlSeconds`. */
  ttlSeconds?: number;
  /** Defaults to full session (`null`). */
  scope?: SessionScope;
  /** Bind session to a device when known (e.g. registration device). */
  deviceId?: string | null;
}

export interface ResolvedAccessToken {
  userId: string;
  deviceId: string | null;
  /** `null` = full session. */
  scope: string | null;
  /** Present so callers can revoke the exact session (e.g. after recovery ack). */
  tokenHash: string;
  /** Absolute expiry of this access token. Null for header-user auth. */
  expiresAt: string | null;
  /**
   * Primary key of the sessions row. Absent on header-user auth and older mocks.
   * Used to scope pending recovery device bindings to the creating session.
   */
  sessionId?: string;
  /** Set after this session proves the recovery key. Absent on older mocks. */
  recoveryProvedAt?: string | null;
  /** Single-use recovery possession challenge. Not a proof by itself. */
  recoveryChallenge?: string | null;
  recoveryChallengeExpiresAt?: string | null;
}

export interface SessionServiceDeps {
  sessions: Pick<
    SessionsRepository,
    | "createSession"
    | "findValidByTokenHash"
    | "bindDevice"
    | "deleteByDeviceId"
    | "deleteByTokenHash"
    | "markRecoveryProved"
    | "setRecoveryChallenge"
    | "consumeRecoveryChallenge"
  > &
    Partial<Pick<SessionsRepository, "deleteByUserId">>;
  config: Pick<ApiConfig, "sessionTtlSeconds">;
  /**
   * Self-hosted gate: return false when the account is blocked or not a member of
   * the instance workspace. Fail-closed — no session is minted.
   */
  assertInstanceAccess?: (userId: string) => Promise<boolean>;
  now?: () => Date;
}

export class SessionService {
  private readonly sessions: SessionServiceDeps["sessions"];
  private readonly config: Pick<ApiConfig, "sessionTtlSeconds">;
  private readonly assertInstanceAccess?: (userId: string) => Promise<boolean>;
  private readonly now: () => Date;

  constructor(deps: SessionServiceDeps) {
    this.sessions = deps.sessions;
    this.config = deps.config;
    this.assertInstanceAccess = deps.assertInstanceAccess;
    this.now = deps.now ?? (() => new Date());
  }

  hashAccessToken(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
  }

  mintAccessToken(): string {
    return randomBytes(32).toString("hex");
  }

  async createSession(
    userId: string,
    options: CreateSessionOptions = {},
  ): Promise<{ accessToken: string; expiresAt: string; scope: SessionScope }> {
    if (this.assertInstanceAccess) {
      const allowed = await this.assertInstanceAccess(userId);
      if (!allowed) {
        throw new SessionServiceError(
          "ACCOUNT_BLOCKED",
          403,
          "account access to this instance has been revoked",
        );
      }
    }
    const accessToken = this.mintAccessToken();
    const now = this.now();
    const ttlSeconds = options.ttlSeconds ?? this.config.sessionTtlSeconds;
    const scope = options.scope === undefined ? SESSION_SCOPE_FULL : options.scope;
    const expires = new Date(now.getTime() + ttlSeconds * 1000);
    const expiresAt = expires.toISOString();
    await this.sessions.createSession({
      userId,
      tokenHash: this.hashAccessToken(accessToken),
      expiresAtIso: expiresAt,
      deviceId: options.deviceId ?? null,
      scope,
    });
    return { accessToken, expiresAt, scope };
  }

  async resolveAccessToken(token: string): Promise<ResolvedAccessToken | null> {
    const trimmed = token.trim();
    if (!trimmed) {
      return null;
    }
    const nowIso = this.now().toISOString();
    const row = await this.sessions.findValidByTokenHash(
      this.hashAccessToken(trimmed),
      nowIso,
    );
    if (!row) {
      return null;
    }
    return {
      userId: row.userId,
      deviceId: row.deviceId,
      scope: isFullSessionScope(row.scope) ? null : row.scope,
      tokenHash: this.hashAccessToken(trimmed),
      expiresAt: row.expiresAt,
      sessionId: row.id,
      recoveryProvedAt: row.recoveryProvedAt,
      recoveryChallenge: row.recoveryChallenge,
      recoveryChallengeExpiresAt: row.recoveryChallengeExpiresAt,
    };
  }

  /** Attach a registered device to the caller's current access-token session. */
  async bindAccessTokenDevice(
    accessToken: string,
    userId: string,
    deviceId: string,
    options?: { replaceExistingDevice?: boolean },
  ): Promise<boolean> {
    const trimmed = accessToken.trim();
    if (!trimmed || !deviceId) {
      return false;
    }
    return this.sessions.bindDevice({
      tokenHash: this.hashAccessToken(trimmed),
      userId,
      deviceId,
      replaceExistingDevice: options?.replaceExistingDevice === true,
    });
  }

  /** Remember that this access token proved the recovery key. */
  async markRecoveryProved(accessToken: string, userId: string): Promise<boolean> {
    const trimmed = accessToken.trim();
    if (!trimmed || !this.sessions.markRecoveryProved) {
      return false;
    }
    return this.sessions.markRecoveryProved({
      tokenHash: this.hashAccessToken(trimmed),
      userId,
    });
  }

  async setRecoveryChallenge(
    accessToken: string,
    userId: string,
    challenge: string,
    expiresAtIso: string,
  ): Promise<boolean> {
    const trimmed = accessToken.trim();
    if (!trimmed || !challenge || !expiresAtIso || !this.sessions.setRecoveryChallenge) {
      return false;
    }
    return this.sessions.setRecoveryChallenge({
      tokenHash: this.hashAccessToken(trimmed),
      userId,
      challenge,
      expiresAtIso,
    });
  }

  async consumeRecoveryChallenge(
    accessToken: string,
    userId: string,
    challenge: string,
  ): Promise<boolean> {
    const trimmed = accessToken.trim();
    if (!trimmed || !challenge || !this.sessions.consumeRecoveryChallenge) {
      return false;
    }
    return this.sessions.consumeRecoveryChallenge({
      tokenHash: this.hashAccessToken(trimmed),
      userId,
      challenge,
    });
  }

  /** End all server sessions bound to a device (revoke / sign-out). */
  async revokeSessionsForDevice(userId: string, deviceId: string): Promise<void> {
    await this.sessions.deleteByDeviceId({ userId, deviceId });
  }

  /** End every server session for a user (including unbound bootstrap sessions). */
  async revokeSessionsForUser(userId: string): Promise<void> {
    if (!this.sessions.deleteByUserId) {
      return;
    }
    await this.sessions.deleteByUserId(userId);
  }

  async revokeAccessToken(token: string): Promise<boolean> {
    const trimmed = token.trim();
    if (!trimmed) {
      return false;
    }
    return this.sessions.deleteByTokenHash(this.hashAccessToken(trimmed));
  }
}
