import type { Logger } from "../logger.ts";

/**
 * Context for {@link ApiEnterprisePlugin.isTwoFactorEnrollmentAllowed}.
 * Non-secret fields only — never includes passwords, codes, or key material.
 */
export type TwoFactorEnrollmentPolicyContext = {
  userId: string;
};

/** Default budget for a plugin enrollment-policy hook before Core abandons waiting. */
export const TWO_FACTOR_ENROLLMENT_POLICY_HOOK_TIMEOUT_MS = 2_000;

export type TwoFactorEnrollmentPolicyPluginHook = {
  id: string;
  isTwoFactorEnrollmentAllowed?(
    ctx: TwoFactorEnrollmentPolicyContext,
  ): boolean | void | Promise<boolean | void>;
};

export type EvaluateTwoFactorEnrollmentAllowedOptions = {
  plugins: readonly TwoFactorEnrollmentPolicyPluginHook[];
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
          reject(new Error("two-factor enrollment policy hook timed out"));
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
 * Ask every plugin that implements `isTwoFactorEnrollmentAllowed`.
 *
 * Returns `false` when any plugin returns exactly `false` (enrollment disallowed
 * for UI / client settings). Otherwise returns `true` (default Core behaviour).
 *
 * Fail open for the UI signal: omit, `true`, `undefined`, throw, or timeout →
 * treated as allowed. Server enroll endpoints remain independently enforceable
 * by plugins (e.g. HTTP 403); this flag only hides client enrollment UI.
 */
export async function evaluateTwoFactorEnrollmentAllowed(
  ctx: TwoFactorEnrollmentPolicyContext,
  options: EvaluateTwoFactorEnrollmentAllowedOptions,
): Promise<boolean> {
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : TWO_FACTOR_ENROLLMENT_POLICY_HOOK_TIMEOUT_MS;
  const logger = options.logger;

  const hooks = options.plugins.filter(
    (
      plugin,
    ): plugin is TwoFactorEnrollmentPolicyPluginHook & {
      isTwoFactorEnrollmentAllowed: NonNullable<
        TwoFactorEnrollmentPolicyPluginHook["isTwoFactorEnrollmentAllowed"]
      >;
    } => typeof plugin.isTwoFactorEnrollmentAllowed === "function",
  );
  if (hooks.length === 0) {
    return true;
  }

  for (const plugin of hooks) {
    try {
      const decision = await raceWithTimeout(
        Promise.resolve(plugin.isTwoFactorEnrollmentAllowed(ctx)),
        timeoutMs,
      );
      if (decision === false) {
        return false;
      }
    } catch {
      // Do not log the thrown value: plugin errors may include secret-bearing text.
      logger?.warn("plugin isTwoFactorEnrollmentAllowed failed", {
        pluginId: plugin.id,
        userId: ctx.userId,
      });
    }
  }
  return true;
}
