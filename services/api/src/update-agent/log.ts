import { createLogger, type Logger } from "../logger.ts";
import { scrubSecrets } from "./registry-auth.ts";

/** Stages emitted on update-agent stdout during apply / rollback. */
export type UpdateAgentStage =
  | "job_start"
  | "download"
  | "signature_verify"
  | "trust_update"
  | "pull"
  | "replace"
  | "health_wait"
  | "success"
  | "rollback_start"
  | "rollback_step"
  | "rollback_result"
  | "failure";

const SENSITIVE_FIELD_KEYS = new Set([
  "password",
  "token",
  "authorization",
  "auth",
  "registryauth",
  "xregistryauth",
  "license",
  "licensekey",
  "okkeylicensekey",
  "secret",
  "credentials",
  "env",
  "headers",
]);

export type UpdateAgentLogFields = Record<string, unknown>;

/**
 * Structured stage logger for the update agent.
 * Uses the shared API JSON logger (stdout). Never writes secrets.
 */
export function createUpdateAgentLogger(
  base: Logger = createLogger(),
  secrets: readonly string[] = [],
): UpdateAgentLogger {
  return {
    log(stage, message, fields, level = "info") {
      const safe = redactLogFields(fields, secrets);
      base[level](message, { stage, ...safe });
    },
    withSecrets(extra) {
      return createUpdateAgentLogger(base, [...secrets, ...extra]);
    },
  };
}

export type UpdateAgentLogger = {
  log(
    stage: UpdateAgentStage,
    message: string,
    fields?: UpdateAgentLogFields,
    level?: "info" | "warn" | "error",
  ): void;
  withSecrets(extra: readonly string[]): UpdateAgentLogger;
};

export function redactLogFields(
  fields: UpdateAgentLogFields | undefined,
  secrets: readonly string[] = [],
): UpdateAgentLogFields {
  if (!fields) {
    return {};
  }
  const out: UpdateAgentLogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SENSITIVE_FIELD_KEYS.has(key.toLowerCase().replace(/[^a-z0-9_]/g, ""))) {
      out[key] = "[redacted]";
      continue;
    }
    if (typeof value === "string") {
      out[key] = scrubSecrets(value, secrets);
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      out[key] = "[omitted]";
      continue;
    }
    out[key] = value;
  }
  return out;
}
