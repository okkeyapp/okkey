import type { Logger } from "../logger.ts";

/**
 * Context for {@link ApiEnterprisePlugin.onDevicePendingApproval}.
 * Non-secret fields only — never includes master password, tokens, or key material.
 * Wrap *public* keys from the registration placeholder may be included so a plugin
 * can seal a real share-B envelope to this device; private wrap keys stay on the client.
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
  /**
   * Wrap public keys extracted from the hybrid share-B placeholder stored at
   * registration. Present when Core has a framed hybrid for this pending device.
   * Plugins that auto-approve must seal `clientShare` to these keys.
   */
  deviceShareWrap: {
    ed25519PublicKeyB64: string;
    mlkemEncapsulationKeyB64: string;
  } | null;
};

/**
 * Plugin decision for a device that would otherwise stay `pending_approval`.
 *
 * `{ approve: true, clientShare }` asks Core to trust the device via
 * `approvePendingWithClientShare` using the supplied hybrid share-B envelope
 * (must be sealed to {@link DevicePendingApprovalContext.deviceShareWrap},
 * must not reuse the registration placeholder).
 *
 * `undefined`, `{ approve: false }`, `{ approve: true }` without a usable
 * `clientShare`, or a thrown/timed-out hook leave the device pending (fail closed).
 */
export type DevicePendingApprovalDecision = {
  approve: boolean;
  /**
   * Base64 hybrid X25519+ML-KEM share-B envelope for this pending device.
   * Required when `approve` is true. Core validates transport shape, recipient
   * wrap keys, and non-reuse before writing trust.
   */
  clientShare?: string;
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
 * Normalize a winning approve decision so callers always see a plain object.
 * Preserves an optional `clientShare` string when present.
 */
export function normalizeDevicePendingApprovalDecision(
  decision: DevicePendingApprovalDecision,
): DevicePendingApprovalDecision {
  const clientShare =
    typeof decision.clientShare === "string" ? decision.clientShare : undefined;
  return clientShare === undefined
    ? { approve: true }
    : { approve: true, clientShare };
}

/**
 * Ask every plugin that implements `onDevicePendingApproval`.
 * Returns the first `{ approve: true, … }` decision within the timeout, or null.
 * Errors and timeouts are logged without sensitive detail and treated as not approved (fail closed).
 * Plugins are consulted sequentially; the first approve wins (later hooks are skipped).
 * Core still fail-closes when the winning decision lacks a usable `clientShare`.
 */
export async function evaluateDevicePendingApprovalHooks(
  ctx: DevicePendingApprovalContext,
  options: EvaluateDevicePendingApprovalOptions,
): Promise<DevicePendingApprovalDecision | null> {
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
    return null;
  }

  for (const plugin of hooks) {
    try {
      const decision = await raceWithTimeout(
        Promise.resolve(plugin.onDevicePendingApproval(ctx)),
        timeoutMs,
      );
      if (isApproveTrue(decision) && decision) {
        return normalizeDevicePendingApprovalDecision(decision);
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
  return null;
}
