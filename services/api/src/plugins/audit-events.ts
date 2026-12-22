import type { Logger } from "../logger.ts";

/**
 * Security / admin audit events Core may hand to an optional enterprise plugin.
 * Never includes passwords, codes, tokens, key material, or vault record content —
 * only opaque ids, types, result, and coarse request metadata.
 */
export type AuditEventType =
  | "auth.login"
  | "auth.two_factor"
  | "device.approved"
  | "device.rejected"
  | "workspace.member.invited"
  | "workspace.member.role_changed"
  | "workspace.member.removed"
  | "vault.access.granted"
  | "vault.access.revoked";

export type AuditEventResult = "success" | "failure";

export type AuditTargetType =
  | "user"
  | "device"
  | "workspace_invitation"
  | "workspace_member"
  | "vault";

export type AuditEventTarget = {
  id: string;
  type: AuditTargetType;
};

/**
 * One security event delivered to {@link ApiEnterprisePlugin.onAuditEvent}.
 * All fields are non-secret. Absent actor/target/ip/client use `null`.
 */
export type AuditEvent = {
  type: AuditEventType;
  /** ISO-8601 timestamp when the action completed (or failed). */
  timestamp: string;
  /** Acting user id when known; null for anonymous / unknown-user failures. */
  actorId: string | null;
  /** Primary object of the action when applicable. */
  target: AuditEventTarget | null;
  /**
   * Workspace the event belongs to, when workspace-scoped. Optional for backwards
   * compatibility; omitted (not null) on events without workspace context.
   * Needed because, for example, on member removal the membership row is already
   * deleted and `target.id` is the user id.
   */
  workspaceId?: string;
  result: AuditEventResult;
  /** Client IP when known from the request path. */
  ip: string | null;
  /** Truncated User-Agent (or similar client label) when known. */
  client: string | null;
};

/** Keys that must never appear on an audit event payload (defense in depth). */
export const AUDIT_EVENT_FORBIDDEN_FIELDS = [
  "password",
  "masterPassword",
  "master_password",
  "loginKey",
  "login_key",
  "code",
  "token",
  "accessToken",
  "access_token",
  "refreshToken",
  "refresh_token",
  "keyShare",
  "key_share",
  "deviceShare",
  "device_share",
  "encryptedVaultKey",
  "encrypted_vault_key",
  "encryptedPayload",
  "encrypted_payload",
  "recordContent",
  "record_content",
  "secret",
  "verifier",
] as const;

export type AuditEventForbiddenField = (typeof AUDIT_EVENT_FORBIDDEN_FIELDS)[number];

const FORBIDDEN_FIELD_SET: ReadonlySet<string> = new Set(AUDIT_EVENT_FORBIDDEN_FIELDS);

/** Default budget for a plugin `onAuditEvent` hook before Core abandons waiting. */
export const AUDIT_EVENT_HOOK_TIMEOUT_MS = 2_000;

/** Max length stored for the `client` field (User-Agent). */
export const AUDIT_EVENT_CLIENT_MAX_LENGTH = 256;

export type AuditEventEmitter = {
  /**
   * Fire-and-forget delivery to plugins that implement `onAuditEvent`.
   * Never throws to the caller; hook errors and timeouts are logged without
   * sensitive detail and do not affect the request outcome.
   */
  emit(event: AuditEvent): void;
};

export type AuditEventPluginHook = {
  id: string;
  onAuditEvent?(event: AuditEvent): void | Promise<void>;
};

export type CreateAuditEventEmitterOptions = {
  plugins: readonly AuditEventPluginHook[];
  logger?: Pick<Logger, "warn">;
  /** Override hook wait budget (tests). */
  timeoutMs?: number;
  /** Override clock (tests). */
  now?: () => Date;
};

/**
 * Truncate and sanitize a client label for audit metadata.
 * Returns null for empty / non-string input.
 */
export function sanitizeAuditClient(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.length > AUDIT_EVENT_CLIENT_MAX_LENGTH
    ? trimmed.slice(0, AUDIT_EVENT_CLIENT_MAX_LENGTH)
    : trimmed;
}

/**
 * Build a complete {@link AuditEvent} with a fresh timestamp.
 * Does not accept secret-bearing fields — only the allowlisted shape.
 */
export function buildAuditEvent(input: {
  type: AuditEventType;
  actorId?: string | null;
  target?: AuditEventTarget | null;
  workspaceId?: string | null;
  result: AuditEventResult;
  ip?: string | null;
  client?: string | null;
  timestamp?: string;
  now?: () => Date;
}): AuditEvent {
  const now = input.now ?? (() => new Date());
  const workspaceId =
    typeof input.workspaceId === "string" && input.workspaceId.trim()
      ? input.workspaceId.trim()
      : undefined;
  return {
    type: input.type,
    timestamp: input.timestamp ?? now().toISOString(),
    actorId: input.actorId ?? null,
    target: input.target ?? null,
    ...(workspaceId ? { workspaceId } : {}),
    result: input.result,
    ip: typeof input.ip === "string" && input.ip.trim() ? input.ip.trim() : null,
    client: sanitizeAuditClient(input.client),
  };
}

/**
 * True when `value` (object tree) contains a forbidden secret-bearing key.
 * Used by tests and by the emitter before plugin delivery.
 */
export function auditEventContainsForbiddenField(value: unknown): boolean {
  return findForbiddenAuditField(value) !== null;
}

/** First forbidden key found in a nested object, or null when clean. */
export function findForbiddenAuditField(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findForbiddenAuditField(entry);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (typeof value !== "object") {
    return null;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_FIELD_SET.has(key)) {
      return key;
    }
    const found = findForbiddenAuditField(child);
    if (found) {
      return found;
    }
  }
  return null;
}

async function raceWithTimeout<T>(
  action: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      action,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("audit event hook timed out"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Create a Core-side audit emitter.
 * Calls every plugin `onAuditEvent` concurrently, each under a timeout.
 * Failures are isolated: one plugin cannot break the request or other plugins.
 */
export function createAuditEventEmitter(
  options: CreateAuditEventEmitterOptions,
): AuditEventEmitter {
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : AUDIT_EVENT_HOOK_TIMEOUT_MS;
  const logger = options.logger;

  return {
    emit(event: AuditEvent): void {
      if (findForbiddenAuditField(event)) {
        logger?.warn("audit event dropped: forbidden field", {
          type: event.type,
          result: event.result,
        });
        return;
      }

      const hooks = options.plugins.filter(
        (plugin): plugin is AuditEventPluginHook & {
          onAuditEvent: (event: AuditEvent) => void | Promise<void>;
        } => typeof plugin.onAuditEvent === "function",
      );
      if (hooks.length === 0) {
        return;
      }

      for (const plugin of hooks) {
        void (async () => {
          try {
            await raceWithTimeout(Promise.resolve(plugin.onAuditEvent(event)), timeoutMs);
          } catch {
            // Do not log the thrown value: plugin errors may include secret-bearing text.
            logger?.warn("plugin onAuditEvent failed", {
              pluginId: plugin.id,
              type: event.type,
              result: event.result,
            });
          }
        })();
      }
    },
  };
}

/** No-op emitter used when no plugins are loaded. */
export function createNoopAuditEventEmitter(): AuditEventEmitter {
  return {
    emit() {},
  };
}
