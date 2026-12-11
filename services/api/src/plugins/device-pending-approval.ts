import type { Logger } from "../logger.ts";

/**
 * Context for {@link ApiEnterprisePlugin.onDevicePendingApproval}.
 * Non-secret fields only — never includes master password, tokens, or key material.
 */
export type DevicePendingApprovalContext = {
  userId: string;
  /** Account email when known; null when the user row is missing. */
  userEmail: string | null;
  /**
   * Organization / instance workspace id when Core can resolve one for this user.
   * Null when the account has no accessible workspace (or resolver is absent).
   */
  organizationId: string | null;
  deviceId: string;
  /** Client type / channel label (web, desktop, extension, …). */
  deviceType: string;
  deviceName: string;
  /** Client IP when known from the register path. */
  ip: string | null;
  /** Truncated User-Agent when known. */
  userAgent: string | null;
};

/**
 * Plugin decision for a device that would otherwise stay `pending_approval`.
 * `{ approve: true }` asks Core to trust the device via the normal approval path.
 * `undefined`, `{ approve: false }`, or a thrown/timed-out hook leave the device pending.
 */
export type DevicePendingApprovalDecision = {
  approve: boolean;
};

/** Default budget for a plugin `onDevicePendingApproval` hook before Core abandons waiting. */
export const DEVICE_PENDING_APPROVAL_HOOK_TIMEOUT_MS = 2_000;

/** Max length stored for the `userAgent` field on the hook context. */
export const DEVICE_PENDING_APPROVAL_USER_AGENT_MAX_LENGTH = 256;

export type DevicePendingApprovalPluginHook = {
  id: string;
  onDevicePendingApproval?(
    ctx: DevicePendingApprovalContext,
  ): DevicePendingApprovalDecision | void | Promise<DevicePendingApprovalDecision | void>;
};

export type EvaluateDevicePendingApprovalOptions = {
  plugins: readonly DevicePendingApprovalPluginHook[];
  logger?: Pick<Logger, "warn">;
  /** Override hook wait budget (tests). */
  timeoutMs?: number;
};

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
          reject(new Error("device pending approval hook timed out"));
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
 * Truncate and sanitize a User-Agent for hook context.
 * Returns null for empty / non-string input.
 */
export function sanitizeDevicePendingApprovalUserAgent(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.length > DEVICE_PENDING_APPROVAL_USER_AGENT_MAX_LENGTH
    ? trimmed.slice(0, DEVICE_PENDING_APPROVAL_USER_AGENT_MAX_LENGTH)
    : trimmed;
}

function isApproveTrue(decision: DevicePendingApprovalDecision | void | null | undefined): boolean {
  return Boolean(decision && typeof decision === "object" && decision.approve === true);
}

/**
 * Ask every plugin that implements `onDevicePendingApproval`.
 * Returns true when any hook returns `{ approve: true }` within the timeout.
 * Errors and timeouts are logged without sensitive detail and treated as not approved (fail closed).
 * Plugins are consulted sequentially; the first approve wins (later hooks are skipped).
 */
export async function evaluateDevicePendingApprovalHooks(
  ctx: DevicePendingApprovalContext,
  options: EvaluateDevicePendingApprovalOptions,
): Promise<boolean> {
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : DEVICE_PENDING_APPROVAL_HOOK_TIMEOUT_MS;
  const logger = options.logger;

  const hooks = options.plugins.filter(
    (
      plugin,
    ): plugin is DevicePendingApprovalPluginHook & {
      onDevicePendingApproval: NonNullable<
        DevicePendingApprovalPluginHook["onDevicePendingApproval"]
      >;
    } => typeof plugin.onDevicePendingApproval === "function",
  );
  if (hooks.length === 0) {
    return false;
  }

  for (const plugin of hooks) {
    try {
      const decision = await raceWithTimeout(
        Promise.resolve(plugin.onDevicePendingApproval(ctx)),
        timeoutMs,
      );
      if (isApproveTrue(decision)) {
        return true;
      }
    } catch {
      // Do not log the thrown value: plugin errors may include secret-bearing text.
      logger?.warn("plugin onDevicePendingApproval failed", {
        pluginId: plugin.id,
        userId: ctx.userId,
        deviceId: ctx.deviceId,
      });
    }
  }
  return false;
}
