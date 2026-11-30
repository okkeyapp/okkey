/**
 * Okkey worker process — background jobs + Redis email queue consumer.
 *
 * Jobs: item purge, capsule cleanup, email delivery (`okkey:email:queue`).
 *
 * Run locally: `yarn dev:worker` (loads `services/api/.env` via loadConfig;
 * optional overrides in `services/worker/.env` are loaded first if present).
 *
 * Docker: same image as API with `CMD` pointing at this entrypoint.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AttachmentService } from "./attachments/service.ts";
import { WorkspaceStorageQuotaService } from "./storage-quota/service.ts";
import { CapsuleService } from "./capsule/service.ts";
import { MmdbGeoIpLookup } from "./capsule/geoip.ts";
import { loadConfig } from "./config.ts";
import { initEntityIdGenerator } from "./entity-id.ts";
import { resolveDeadLetterSealKey, startEmailQueueConsumer } from "./email/queue.ts";
import { createTransportEmailSender } from "./email/service.ts";
import { MailSettingsService } from "./mail-settings/service.ts";
import { PostgresServerMailSettingsStore } from "./mail-settings/store.ts";
import { ItemPurgeService } from "./item-purge/service.ts";
import { startBackgroundJobs } from "./jobs/background-jobs.ts";
import { createLogger } from "./logger.ts";
import { loadEnterprisePlugins } from "./plugins/load-enterprise-plugins.ts";
import { notifyPluginsOutboundMailDeadLettered } from "./plugins/outbound-mail.ts";
import { buildPluginWorkerContext } from "./plugins/plugin-worker-context.ts";
import { createStorageLayer } from "./storage/index.ts";
import {
  KeyFieldFileStorage,
  loadKeyFieldFileStorageConfigFromEnv,
} from "./storage/key-field-file-storage.ts";
import { backfillLegacyDeviceShares } from "./device/legacy-device-share-backfill.ts";
import { applySqlMigrations } from "./storage/migrate.ts";

const workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../worker");

function loadWorkerEnvFile(): void {
  const filePath = path.join(workerDir, ".env");
  if (!existsSync(filePath)) {
    return;
  }
  const content = readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex < 0) {
      continue;
    }
    const key = trimmed.slice(0, separatorIndex).trim();
    const rawValue = trimmed.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key && process.env[key] === undefined) {
      process.env[key] = rawValue;
    }
  }
}

async function main(): Promise<void> {
  loadWorkerEnvFile();
  const config = loadConfig();
  initEntityIdGenerator(config.snowflakeNodeId);
  const logger = createLogger();
  const storage = await createStorageLayer(config, logger);

  // Worker can apply migrations if it starts before API (compose race); idempotent.
  await applySqlMigrations(storage.postgres, { logger });
  await backfillLegacyDeviceShares(storage.postgres, {
    approvalTtlMs: config.deviceApprovalTtlSeconds * 1000,
    logger,
  });

  const geoIp = new MmdbGeoIpLookup(config.geoIpEnabled, config.geoIpDbPath, logger);
  const storageQuota = new WorkspaceStorageQuotaService({ db: storage.postgres, config });
  const capsuleService = new CapsuleService({
    db: storage.postgres,
    redis: storage.redis,
    users: storage.repositories.users,
    objectStorage: storage.objectStorage,
    storageQuota,
    geoIp,
    config,
    log: logger,
  });

  const keyFieldFileStorageConfig = loadKeyFieldFileStorageConfigFromEnv();
  const keyFieldFileStorage = keyFieldFileStorageConfig
    ? new KeyFieldFileStorage(keyFieldFileStorageConfig)
    : undefined;
  if (keyFieldFileStorage) {
    await keyFieldFileStorage.ensureBucket();
  }

  const attachmentService = keyFieldFileStorage
    ? new AttachmentService({
        storage: keyFieldFileStorage,
        attachments: storage.repositories.attachments,
        vaults: storage.repositories.vaults,
        workspaces: storage.repositories.workspaces,
        events: storage.repositories.events,
        softDeletes: storage.repositories.vaultItemSoftDeletes,
        templates: storage.repositories.workspaceItemTemplates,
        config,
        storageQuota,
        // Worker only purges attachments; branding checks are unused on this path.
        canUpdateWorkspaceBranding: async () => false,
      })
    : undefined;

  const itemPurgeService = new ItemPurgeService({
    events: storage.repositories.events,
    softDeletes: storage.repositories.vaultItemSoftDeletes,
    attachments: attachmentService,
  });

  // Validate/create transport before starting jobs so a bad EMAIL_* env exits
  // instead of leaving purge/capsule timers + open Redis/Postgres sockets alive.
  const mailSettings = new MailSettingsService({
    store: new PostgresServerMailSettingsStore(storage.postgres),
    config,
    users: storage.repositories.users,
    workspaces: storage.repositories.workspaces,
    logger,
  });
  await mailSettings.probeLegacySmtpOnce();
  const emailTransport = await createTransportEmailSender(config, logger, mailSettings);

  // Load plugins for optional dead-letter hooks only (no register() / no HTTP in the worker).
  const enterpriseLoad = await loadEnterprisePlugins(config);
  if (enterpriseLoad.loadError) {
    logger.warn("enterprise plugins not loadable in worker; dead-letter hooks skipped", {
      error: enterpriseLoad.loadError,
    });
  }
  const enterprisePlugins = enterpriseLoad.plugins;
  const pluginWorkerCtx = buildPluginWorkerContext({
    postgres: storage.postgres,
    logger,
    config,
  });

  const jobs = startBackgroundJobs({
    itemPurgeService,
    capsuleService,
    logger,
  });

  const emailConsumer = startEmailQueueConsumer({
    redis: storage.redis,
    transport: emailTransport,
    logger,
    deadLetterSealKey: resolveDeadLetterSealKey(config.emailDeadLetterSealSecret),
    onPluginOutboundMailDeadLettered: (event) =>
      notifyPluginsOutboundMailDeadLettered(enterprisePlugins, event, {
        ctx: pluginWorkerCtx,
        logger,
      }),
  });

  logger.info("worker started", {
    nodeEnv: config.nodeEnv,
    jobs: ["item-purge", "capsule-cleanup", "email-queue"],
    emailProvider: config.emailProvider,
    emailDeliveryMode: config.emailDeliveryMode,
    ...(enterprisePlugins.length > 0
      ? { enterprisePluginDeadLetterHooks: enterprisePlugins.map((plugin) => plugin.id) }
      : {}),
  });

  const shutdown = async () => {
    logger.info("worker stopping");
    jobs.stop();
    await emailConsumer.stop();
    await storage.close();
  };

  process.once("SIGINT", () => {
    void shutdown();
  });
  process.once("SIGTERM", () => {
    void shutdown();
  });
}

void main().catch((error: unknown) => {
  const logger = createLogger();
  logger.error("worker failed to start", {
    error: error instanceof Error ? error.message : "unknown error",
  });
  // Force exit: open storage sockets (and any started jobs) keep the event loop
  // alive if we only set process.exitCode.
  process.exit(1);
});
