import type { Logger } from "../logger.ts";
import type { QueryExecutor } from "../storage/postgres.ts";
import type { PluginConfig } from "./plugin-config.ts";
import { buildPluginConfig } from "./plugin-config.ts";

/**
 * Worker-side subset of {@link PluginConfig} (TSK-441 allowlist).
 * Same non-secret fields plugins already rely on for dead-letter handling;
 * do not widen without coordinating enterprise hook consumers.
 */
export type ApiEnterprisePluginWorkerConfig = Pick<
  PluginConfig,
  | "deploymentMode"
  | "publicAppBaseUrl"
  | "defaultEmailLocale"
  | "enterpriseModulesEnabled"
>;

/**
 * Minimal context for worker-side plugin hooks (no full `register()`, no secrets).
 * Enough for a dead-letter handler to clear queue state / schedule retry via SQL.
 */
export type ApiEnterprisePluginWorkerContext = {
  postgres: QueryExecutor & {
    transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  };
  logger: Pick<Logger, "info" | "warn" | "error">;
  config: ApiEnterprisePluginWorkerConfig;
};

/**
 * Build a plain worker context object.
 * Config is projected through {@link buildPluginConfig} so the allowlist stays
 * consistent with register-time {@link PluginConfig} (no secret keys).
 */
export function buildPluginWorkerContext(input: {
  postgres: ApiEnterprisePluginWorkerContext["postgres"];
  logger: ApiEnterprisePluginWorkerContext["logger"];
  config: Parameters<typeof buildPluginConfig>[0];
}): ApiEnterprisePluginWorkerContext {
  const pluginConfig = buildPluginConfig(input.config);
  return {
    postgres: input.postgres,
    logger: input.logger,
    config: {
      deploymentMode: pluginConfig.deploymentMode,
      publicAppBaseUrl: pluginConfig.publicAppBaseUrl,
      defaultEmailLocale: pluginConfig.defaultEmailLocale,
      enterpriseModulesEnabled: pluginConfig.enterpriseModulesEnabled,
    },
  };
}
