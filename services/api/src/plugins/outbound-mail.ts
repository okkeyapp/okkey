import type { ApiConfig } from "../config.ts";
import {
  QueuedEmailSender,
  type PluginOutboundMailDeadLetteredEvent,
} from "../email/queue.ts";
import {
  isOutboundEmailDeliverable,
  SMTP_TEST_CONNECTION_TIMEOUT_MS,
  type EmailMessage,
  type EmailSender,
} from "../email/service.ts";
import type { Logger } from "../logger.ts";
import type { MailSettingsService } from "../mail-settings/service.ts";
import {
  incrementFixedWindow,
  type FixedWindowCounterRedis,
} from "../storage/fixed-window-counter.ts";
import { createMemoryRateCounter } from "../device/approval-status-rate-limit.ts";
import type { ApiEnterprisePluginWorkerContext } from "./plugin-worker-context.ts";

export type { PluginOutboundMailDeadLetteredEvent };
export type { ApiEnterprisePluginWorkerContext };

/**
 * Message shape plugins may pass to {@link ApiEnterprisePluginContext.sendOutboundEmail}.
 * Does not accept SMTP credentials or other secret-bearing fields.
 */
export type PluginOutboundEmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
  /**
   * Optional non-secret correlation tag echoed on dead-letter notification.
   * Safe characters only (`[A-Za-z0-9_.:-]`, max 128); ignored when invalid.
   */
  tag?: string;
};

/** Same connect/send budget as Core interactive SMTP test sends. */
export const PLUGIN_OUTBOUND_MAIL_TIMEOUT_MS = SMTP_TEST_CONNECTION_TIMEOUT_MS;

/** Default per-plugin send budget within a rolling 60s window. */
export const DEFAULT_PLUGIN_OUTBOUND_MAIL_RATE_LIMIT_PER_MINUTE = 10;

/** Default per-plugin send budget within a rolling 24h window. */
export const DEFAULT_PLUGIN_OUTBOUND_MAIL_RATE_LIMIT_PER_DAY = 200;

export const PLUGIN_OUTBOUND_MAIL_MINUTE_WINDOW_SECONDS = 60;
export const PLUGIN_OUTBOUND_MAIL_DAY_WINDOW_SECONDS = 86_400;

export type PluginOutboundMailErrorCode =
  | "PLUGIN_OUTBOUND_MAIL_RATE_LIMITED"
  | "PLUGIN_OUTBOUND_MAIL_RECIPIENT_NOT_ALLOWED";

/**
 * Typed failure for plugin outbound mail policy (rate limit / recipient allowlist).
 * Message never includes SMTP passwords or other secret material.
 */
export class PluginOutboundMailError extends Error {
  readonly code: PluginOutboundMailErrorCode;
  readonly statusCode: number;

  constructor(code: PluginOutboundMailErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "PluginOutboundMailError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type PluginOutboundMailApi = {
  isOutboundMailActive(): Promise<boolean>;
  sendOutboundEmail(message: PluginOutboundEmailMessage): Promise<void>;
};

export type PluginOutboundMailDeps = {
  config: ApiConfig;
  /** Stable plugin id used as the rate-limit bucket key. */
  pluginId: string;
  /**
   * When present, activity matches Core OTP/invite mail (`MailSettingsService.isOutboundActive`).
   * When absent, falls back to env-based {@link isOutboundEmailDeliverable}.
   */
  mailSettings?: Pick<MailSettingsService, "isOutboundActive" | "effective">;
  /** Same outbound sender Core uses for OTP / invite mail. */
  emailSender?: EmailSender;
  /** Process-env From used when mail settings do not supply one. */
  fallbackFrom: string;
  /** Override for tests; defaults to {@link PLUGIN_OUTBOUND_MAIL_TIMEOUT_MS}. */
  sendTimeoutMs?: number;
  /**
   * Fixed-window counter (Redis or in-memory). When omitted, an in-memory counter is used.
   */
  rateLimitCounter?: FixedWindowCounterRedis;
  /**
   * Resolve whether `email` belongs to an existing instance user/admin.
   * Combined with {@link ApiConfig.pluginOutboundMailRecipientAllowlist}.
   * Fail-closed when omitted: only the configured allowlist is accepted.
   */
  findUserByEmail?: (email: string) => Promise<{ email: string } | null>;
  /** Override per-minute limit for tests (otherwise config / default). */
  rateLimitPerMinute?: number;
  /** Override per-day limit for tests (otherwise config / default). */
  rateLimitPerDay?: number;
};

async function raceWithTimeout<T>(
  action: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      action,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(message));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function positiveLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

/**
 * Whether a recipient may receive plugin outbound mail:
 * configured allowlist address, or an existing instance user/admin email.
 */
export async function isPluginOutboundRecipientAllowed(
  email: string,
  deps: {
    allowlist: readonly string[];
    findUserByEmail?: (email: string) => Promise<{ email: string } | null>;
  },
): Promise<boolean> {
  const normalized = normalizeEmail(email);
  if (!normalized) {
    return false;
  }
  if (deps.allowlist.some((entry) => normalizeEmail(entry) === normalized)) {
    return true;
  }
  if (!deps.findUserByEmail) {
    return false;
  }
  const user = await deps.findUserByEmail(normalized);
  return Boolean(user?.email);
}

async function consumePluginOutboundRateLimit(
  counter: FixedWindowCounterRedis,
  pluginId: string,
  limits: { perMinute: number; perDay: number },
): Promise<void> {
  const safePluginId = pluginId.trim() || "unknown";
  const minuteKey = `plugin-outbound-mail:minute:${safePluginId}`;
  const dayKey = `plugin-outbound-mail:day:${safePluginId}`;

  const minuteCount = await incrementFixedWindow(
    counter,
    minuteKey,
    PLUGIN_OUTBOUND_MAIL_MINUTE_WINDOW_SECONDS,
  );
  if (minuteCount > limits.perMinute) {
    throw new PluginOutboundMailError(
      "PLUGIN_OUTBOUND_MAIL_RATE_LIMITED",
      429,
      "plugin outbound mail rate limit exceeded",
    );
  }

  const dayCount = await incrementFixedWindow(
    counter,
    dayKey,
    PLUGIN_OUTBOUND_MAIL_DAY_WINDOW_SECONDS,
  );
  if (dayCount > limits.perDay) {
    throw new PluginOutboundMailError(
      "PLUGIN_OUTBOUND_MAIL_RATE_LIMITED",
      429,
      "plugin outbound mail rate limit exceeded",
    );
  }
}

/**
 * Notify plugins that Core outbound mail just became active (SMTP tested successfully).
 * Invoked at the same moment pending invitations are resent. Optional hooks only.
 * Failures are logged without secret-bearing detail and do not abort other plugins.
 */
export async function notifyPluginsOutboundMailActivated(
  plugins: readonly {
    id: string;
    onOutboundMailActivated?: () => void | Promise<void>;
  }[],
  logger?: Pick<Logger, "warn">,
): Promise<void> {
  for (const plugin of plugins) {
    if (!plugin.onOutboundMailActivated) {
      continue;
    }
    try {
      await plugin.onOutboundMailActivated();
    } catch {
      // Do not log the thrown value: plugin errors may include secret-bearing text.
      logger?.warn("plugin onOutboundMailActivated failed", {
        pluginId: plugin.id,
      });
    }
  }
}

/**
 * Notify the owning plugin that its queued outbound mail was dead-lettered.
 * Only the matching `pluginId` hook runs. Passes optional worker `ctx` (no `register()`).
 * Hook errors are contained.
 */
export async function notifyPluginsOutboundMailDeadLettered(
  plugins: readonly {
    id: string;
    onOutboundMailDeadLettered?: (
      event: PluginOutboundMailDeadLetteredEvent,
      ctx?: ApiEnterprisePluginWorkerContext,
    ) => void | Promise<void>;
  }[],
  event: PluginOutboundMailDeadLetteredEvent,
  options?: {
    ctx?: ApiEnterprisePluginWorkerContext;
    logger?: Pick<Logger, "warn">;
  },
): Promise<void> {
  const plugin = plugins.find((entry) => entry.id === event.pluginId);
  if (!plugin?.onOutboundMailDeadLettered) {
    return;
  }
  const logger = options?.logger ?? options?.ctx?.logger;
  try {
    await plugin.onOutboundMailDeadLettered(event, options?.ctx);
  } catch {
    logger?.warn("plugin onOutboundMailDeadLettered failed", {
      pluginId: plugin.id,
      jobId: event.jobId,
    });
  }
}

/**
 * Plugin-facing outbound mail helpers that mirror Core OTP/invite delivery:
 * DB-verified SMTP when mail settings are active, otherwise env deliverability.
 * Never exposes SMTP passwords or other secret material.
 * Enforces per-plugin rate limits and a recipient allowlist (instance users + env).
 */
export function createPluginOutboundMailApi(deps: PluginOutboundMailDeps): PluginOutboundMailApi {
  const timeoutMs =
    typeof deps.sendTimeoutMs === "number" &&
    Number.isFinite(deps.sendTimeoutMs) &&
    deps.sendTimeoutMs > 0
      ? deps.sendTimeoutMs
      : PLUGIN_OUTBOUND_MAIL_TIMEOUT_MS;

  const rateLimitCounter = deps.rateLimitCounter ?? createMemoryRateCounter();
  const perMinute = positiveLimit(
    deps.rateLimitPerMinute ?? deps.config.pluginOutboundMailRateLimitPerMinute,
    DEFAULT_PLUGIN_OUTBOUND_MAIL_RATE_LIMIT_PER_MINUTE,
  );
  const perDay = positiveLimit(
    deps.rateLimitPerDay ?? deps.config.pluginOutboundMailRateLimitPerDay,
    DEFAULT_PLUGIN_OUTBOUND_MAIL_RATE_LIMIT_PER_DAY,
  );
  const allowlist = deps.config.pluginOutboundMailRecipientAllowlist ?? [];

  return {
    async isOutboundMailActive(): Promise<boolean> {
      if (deps.mailSettings) {
        return deps.mailSettings.isOutboundActive();
      }
      return isOutboundEmailDeliverable(deps.config);
    },

    async sendOutboundEmail(message: PluginOutboundEmailMessage): Promise<void> {
      if (!deps.emailSender) {
        throw new Error("outbound email sender is not configured");
      }
      const to = message.to.trim();
      const subject = message.subject.trim();
      const text = message.text;
      const html = message.html;
      if (!to || !subject) {
        throw new Error("outbound email requires to and subject");
      }

      const allowed = await isPluginOutboundRecipientAllowed(to, {
        allowlist,
        findUserByEmail: deps.findUserByEmail,
      });
      if (!allowed) {
        throw new PluginOutboundMailError(
          "PLUGIN_OUTBOUND_MAIL_RECIPIENT_NOT_ALLOWED",
          403,
          "plugin outbound mail recipient is not allowed",
        );
      }

      await consumePluginOutboundRateLimit(rateLimitCounter, deps.pluginId, {
        perMinute,
        perDay,
      });

      let from = deps.fallbackFrom.trim();
      if (deps.mailSettings) {
        const effective = await deps.mailSettings.effective();
        const resolved = effective.emailFrom.trim();
        if (resolved) {
          from = resolved;
        }
      }
      if (!from) {
        throw new Error("outbound email From address is not configured");
      }

      const payload: EmailMessage = {
        to,
        from,
        subject,
        text,
        html,
      };

      const pluginSource = {
        pluginId: deps.pluginId,
        ...(typeof message.tag === "string" ? { tag: message.tag } : {}),
      };
      const sendPromise =
        deps.emailSender instanceof QueuedEmailSender
          ? deps.emailSender.send(payload, { pluginSource })
          : deps.emailSender.send(payload);
      try {
        await raceWithTimeout(
          sendPromise,
          timeoutMs,
          `outbound email send timed out after ${Math.max(1, Math.ceil(timeoutMs / 1000))}s`,
        );
      } catch (error) {
        void sendPromise.catch(() => undefined);
        throw error;
      }
    },
  };
}
