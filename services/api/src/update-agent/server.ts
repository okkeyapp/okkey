import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { isSystemUpdateError, SystemUpdateError } from "../system-updates/errors.ts";
import {
  BUNDLE_MAX_DOCUMENT_BYTES,
  airgapZipLimits,
  isOfflineBundleDocument,
  verifyOfflineBundle,
  type VerifiedOfflineBundle,
} from "../system-updates/offline-bundle.ts";
import {
  claimedPackageComponent,
  takeKeyStatements,
  takeRegistryAuth,
  UPDATE_KEY_CHANNELS,
  verifyOfflinePackage,
  type OfflinePackagePayload,
  type RegistryPullCredentials,
  type SignedKeyStatement,
  type UpdateKeyChannel,
} from "../system-updates/package-format.ts";
import {
  applyKeyStatements,
  describeKeyring,
  describeRejectedStatements,
  keyringFromPublicKeys,
  keyringWithState,
  type KeyStatementOutcome,
  type UpdateKeyring,
} from "../system-updates/update-keyring.ts";
import type { UpdateComponentResult, UpdateJob } from "../system-updates/service.ts";
import { streamRequestBodyToTempFile } from "../system-updates/stream-archive-upload.ts";
import { applyVerifiedCorePackage, nodeEnvFileEngine, type UpdateApplyEngine } from "./apply.ts";
import { applyVerifiedOfflineBundle } from "./bundle-apply.ts";
import type { CosignRunner, VerifiedImageDigests } from "./cosign-verify.ts";
import { applyVerifiedEnterprisePackage } from "./enterprise-apply.ts";
import { sanitizeUserFacingJobMessage } from "./job-errors.ts";
import { LICENSE_KEY_ENV } from "./license-registry-token.ts";
import { createUpdateAgentLogger, type UpdateAgentLogger } from "./log.ts";
import { credentialSecrets, scrubSecrets } from "./registry-auth.ts";
import { memoryTrustStore, mergeChannelState, type TrustState, type TrustStore } from "./trust-store.ts";

export type UpdateAgentOptions = {
  token: string;
  /** Trusted public key for core (`okkey`) packages. Ignored when `coreKeyring` is set. */
  publicKeyPem: string;
  /**
   * Trusted public key for enterprise packages. Core packages are never checked with this key.
   * Ignored when `enterpriseKeyring` is set.
   */
  enterprisePublicKeyPem?: string;
  /** Configured core key set (up to 3 slots plus local revocations). */
  coreKeyring?: UpdateKeyring;
  /** Configured enterprise key set. Independent from the core set. */
  enterpriseKeyring?: UpdateKeyring;
  /**
   * Persists keys added by signed rollover and keys revoked by signed statements.
   * Defaults to memory (kept for the life of the agent process).
   */
  trustStore?: TrustStore;
  /** Fallback core version when the api container and env file do not name one. */
  coreVersion?: string;
  isolated: boolean;
  project: string;
  envFilePath: string;
  engine: Omit<UpdateApplyEngine, "readEnvFile" | "writeEnvFile">;
  /**
   * Test hook. When it throws, verification is treated as interrupted and apply is not called.
   */
  verify?: typeof verifyOfflinePackage;
  /** Test hook: override cosign CLI for image signature checks. */
  runCosign?: CosignRunner;
  /** Test hook: supply already-verified digest refs (skips cosign). */
  verifiedDigests?: VerifiedImageDigests;
  /** Structured stdout logger for apply/rollback stages. */
  logger?: UpdateAgentLogger;
};

type StoredJob = UpdateJob & { rollbackStarted?: boolean };

export function createUpdateAgent(options: UpdateAgentOptions) {
  const jobs = new Map<string, StoredJob>();
  let active = false;
  const verify = options.verify ?? verifyOfflinePackage;
  const engine = nodeEnvFileEngine(options.engine);
  const baseLog = options.logger ?? createUpdateAgentLogger();
  const trustStore = options.trustStore ?? memoryTrustStore();
  const configuredKeyrings: Record<UpdateKeyChannel, UpdateKeyring> = {
    core: options.coreKeyring ?? singleKeyring("core", options.publicKeyPem),
    enterprise: options.enterpriseKeyring ?? singleKeyring("enterprise", options.enterprisePublicKeyPem ?? ""),
  };

  /** Configured keys plus persisted rollover / revocation state, before new statements. */
  function currentKeyring(channel: UpdateKeyChannel): UpdateKeyring {
    return keyringWithState(configuredKeyrings[channel], trustStore.read()[channel]);
  }

  /**
   * Apply signed key statements to both channels, persist any change, and return
   * the key sets to verify with. Revocations are saved before any package check.
   */
  function prepareTrust(
    statements: readonly SignedKeyStatement[],
    log: UpdateAgentLogger,
  ): Record<UpdateKeyChannel, UpdateKeyring> & { rejected: string } {
    const state = trustStore.read();
    const next: TrustState = { ...state };
    const outcomes: KeyStatementOutcome[] = [];
    let changed = false;
    const keyrings = {} as Record<UpdateKeyChannel, UpdateKeyring>;
    for (const channel of UPDATE_KEY_CHANNELS) {
      const result = applyKeyStatements(
        keyringWithState(configuredKeyrings[channel], state[channel]),
        statements,
      );
      const merged = mergeChannelState(state[channel], result);
      next[channel] = merged.state;
      changed ||= merged.changed;
      keyrings[channel] = result.keyring;
      outcomes.push(...result.outcomes);
      for (const notice of result.keyring.notices) {
        log.log("trust_update", "update signing key notice", { channel, notice }, "warn");
      }
    }
    if (changed) {
      trustStore.write(next);
    }
    for (const outcome of outcomes) {
      log.log(
        "trust_update",
        `key statement ${outcome.status}`,
        {
          channel: outcome.channel,
          action: outcome.action,
          keyId: outcome.keyId,
          signerKeyId: outcome.signerKeyId,
          status: outcome.status,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        },
        outcome.status === "rejected" ? "warn" : "info",
      );
    }
    if (changed) {
      for (const channel of UPDATE_KEY_CHANNELS) {
        log.log("trust_update", "update signing keys changed", {
          channel,
          keys: describeKeyring(keyrings[channel]),
        });
      }
    }
    return { ...keyrings, rejected: describeRejectedStatements(outcomes) };
  }

  async function readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > BUNDLE_MAX_DOCUMENT_BYTES) {
        throw new SystemUpdateError(400, "PACKAGE_TOO_LARGE", "Package exceeds the size limit");
      }
      chunks.push(buffer);
    }
    if (chunks.length === 0) {
      return {};
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    } catch {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package must be JSON");
    }
  }

  async function readZipBody(req: IncomingMessage): Promise<Buffer> {
    const staged = await streamRequestBodyToTempFile(req, {
      maxBytes: airgapZipLimits().maxArchiveBytes,
    });
    try {
      return await readFile(staged.path);
    } finally {
      await staged.cleanup();
    }
  }

  function isZipContentType(req: IncomingMessage): boolean {
    const value = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    return (
      value === "application/zip" ||
      value === "application/octet-stream" ||
      value === "application/x-zip-compressed"
    );
  }

  async function execute(job: StoredJob, document: unknown, bundleZip?: Buffer): Promise<void> {
    job.status = "verifying";
    job.progress = 15;
    let registryCredentials: RegistryPullCredentials | undefined;
    let registryAccess: { registry: string; tokenUrl: string } | undefined;
    try {
      const auth = takeRegistryAuth(document);
      registryCredentials = auth.credentials;
      registryAccess = auth.access;
    } catch (error) {
      fail(job, error, "PACKAGE_INVALID");
      return;
    }
    let keyStatements: SignedKeyStatement[];
    try {
      keyStatements = bundleZip ? [] : takeKeyStatements(document);
    } catch (error) {
      fail(job, error, "PACKAGE_INVALID");
      return;
    }
    let secrets = credentialSecrets(registryCredentials);
    if (bundleZip || isOfflineBundleDocument(document)) {
      await executeBundle(job, bundleZip ?? document, keyStatements, bundleZip);
      return;
    }
    const claimed = claimedPackageComponent(document);
    let payload: OfflinePackagePayload;
    let rejectedStatements = "";
    try {
      const trust = prepareTrust(keyStatements, baseLog);
      rejectedStatements = trust.rejected;
      payload = verify(document, claimed === "enterprise" ? trust.enterprise : trust.core).payload;
    } catch (rawError) {
      const error = withRejectedStatements(rawError, rejectedStatements);
      if (claimed === "enterprise" && isSystemUpdateError(error) && error.code === "TRUST_KEY_MISSING") {
        fail(
          job,
          new SystemUpdateError(
            400,
            "TRUST_KEY_MISSING",
            "No trusted enterprise public key is configured, so the package was not applied",
          ),
          "TRUST_KEY_MISSING",
          secrets,
        );
        return;
      }
      fail(job, error, "VERIFICATION_INTERRUPTED", secrets);
      return;
    }
    job.component = payload.component;
    job.fromVersion = payload.fromVersion;
    job.toVersion = payload.version;
    job.status = "applying";
    job.progress = 60;
    const log = baseLog.withSecrets(secrets);
    log.log("job_start", "update job started", {
      jobId: job.id,
      component: payload.component,
      fromVersion: payload.fromVersion,
      toVersion: payload.version,
    });
    try {
      if (payload.component === "enterprise") {
        secrets = credentialSecrets(registryCredentials);
        await applyVerifiedEnterprisePackage({
          payload,
          engine,
          project: options.project,
          envFilePath: options.envFilePath,
          isolated: options.isolated,
          coreVersionHint: options.coreVersion ?? "",
          registryCredentials,
          registryAccess,
          allowedRegistry: registryAccess?.registry ?? registryCredentials?.server,
          runCosign: options.runCosign,
          verifiedDigests: options.verifiedDigests,
          logger: log.withSecrets(secrets),
        });
      } else {
        await applyVerifiedCorePackage({
          payload,
          engine,
          project: options.project,
          envFilePath: options.envFilePath,
          isolated: options.isolated,
          registryCredentials,
          runCosign: options.runCosign,
          verifiedDigests: options.verifiedDigests,
          logger: log,
        });
      }
      job.status = "succeeded";
      job.progress = 100;
      log.log("success", "update job succeeded", {
        jobId: job.id,
        component: payload.component,
        toVersion: payload.version,
      });
    } catch (error) {
      fail(job, error, "APPLY_FAILED", secrets, log);
    }
  }

  async function executeBundle(
    job: StoredJob,
    document: unknown,
    keyStatements: readonly SignedKeyStatement[],
    bundleZip?: Buffer,
  ): Promise<void> {
    let current: Record<UpdateKeyChannel, UpdateKeyring>;
    try {
      current = { core: currentKeyring("core"), enterprise: currentKeyring("enterprise") };
    } catch (error) {
      fail(job, error, "VERIFICATION_INTERRUPTED");
      return;
    }
    if (current.core.trusted.length === 0 && current.core.problems.length === 0) {
      fail(
        job,
        new SystemUpdateError(
          400,
          "TRUST_KEY_MISSING",
          "No trusted core public key is configured, so the bundle was not applied",
        ),
        "TRUST_KEY_MISSING",
      );
      return;
    }
    if (current.enterprise.trusted.length === 0 && current.enterprise.problems.length === 0) {
      fail(
        job,
        new SystemUpdateError(
          400,
          "TRUST_KEY_MISSING",
          "No trusted enterprise public key is configured, so the bundle was not applied",
        ),
        "TRUST_KEY_MISSING",
      );
      return;
    }
    let bundle: VerifiedOfflineBundle;
    let rejectedStatements = "";
    try {
      bundle = verifyOfflineBundle(
        bundleZip ?? document,
        (bundleStatements) => {
          const trust = prepareTrust([...keyStatements, ...bundleStatements], baseLog);
          rejectedStatements = trust.rejected;
          return { corePublicKeyPem: trust.core, enterprisePublicKeyPem: trust.enterprise };
        },
        bundleZip ? airgapZipLimits() : undefined,
      );
    } catch (error) {
      fail(job, withRejectedStatements(error, rejectedStatements), "VERIFICATION_INTERRUPTED");
      return;
    }
    const report: UpdateComponentResult[] = [
      { component: "okkey", version: bundle.core.version, applied: false },
      { component: "enterprise", version: bundle.enterprise.version, applied: false },
    ];
    job.component = "okkey";
    job.fromVersion = bundle.core.fromVersion;
    job.toVersion = bundle.core.version;
    job.components = report;
    job.status = "applying";
    job.progress = 40;
    try {
      await applyVerifiedOfflineBundle({
        bundle,
        engine,
        project: options.project,
        envFilePath: options.envFilePath,
        isolated: options.isolated,
        coreVersionHint: options.coreVersion ?? "",
        runCosign: options.runCosign,
        verifiedDigests: options.verifiedDigests,
        bundleZip,
      });
      report[0] = { component: "okkey", version: bundle.core.version, applied: true };
      report[1] = { component: "enterprise", version: bundle.enterprise.version, applied: true };
      job.components = report;
      job.status = "succeeded";
      job.progress = 100;
    } catch (error) {
      if (isSystemUpdateError(error) && error.code === "BUNDLE_PARTIAL") {
        report[0] = { component: "okkey", version: bundle.core.version, applied: true };
        job.components = report;
        fail(job, error, "APPLY_FAILED");
        return;
      }
      const reason = error instanceof Error ? error.message : "Core apply failed";
      const clear = reason.includes("Nothing was applied") || reason.includes("Nothing was changed");
      fail(
        job,
        new SystemUpdateError(
          isSystemUpdateError(error) ? error.statusCode : 500,
          isSystemUpdateError(error) ? error.code : "APPLY_FAILED",
          clear ? reason : `Nothing was applied. ${reason}`,
        ),
        "APPLY_FAILED",
      );
    }
  }

  function fail(
    job: StoredJob,
    error: unknown,
    fallback: string,
    secrets: readonly string[] = [],
    log: UpdateAgentLogger = baseLog,
  ): void {
    job.status = "failed";
    const redacted = [...secrets, ...licenseKeySecrets()];
    const safeLog = log.withSecrets(redacted);
    if (isSystemUpdateError(error)) {
      job.errorCode = error.code;
      job.errorMessage = sanitizeUserFacingJobMessage(scrubSecrets(error.message, redacted));
      if (error.stage) {
        job.errorStage = error.stage;
      }
      safeLog.log(
        "failure",
        "update job failed",
        {
          jobId: job.id,
          component: job.component,
          errorCode: job.errorCode,
          errorStage: job.errorStage,
          errorMessage: job.errorMessage,
        },
        "error",
      );
      return;
    }
    job.errorCode = fallback;
    job.errorMessage = sanitizeUserFacingJobMessage(
      scrubSecrets(
        error instanceof Error
          ? error.message
          : "Verification or apply failed. The previous version was kept",
        redacted,
      ),
    );
    safeLog.log(
      "failure",
      "update job failed",
      {
        jobId: job.id,
        component: job.component,
        errorCode: job.errorCode,
        errorMessage: job.errorMessage,
      },
      "error",
    );
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (!authorized(req, options.token)) {
        send(res, 401, { error: "AUTH_REQUIRED", message: "update agent token required" });
        return;
      }
      const url = new URL(req.url ?? "/", "http://update-agent");
      if (req.method === "POST" && url.pathname === "/v1/jobs") {
        if (active) {
          send(res, 409, {
            error: "APPLY_IN_PROGRESS",
            message: "An update is already running",
          });
          return;
        }
        let document: unknown;
        let bundleZip: Buffer | undefined;
        if (isZipContentType(req)) {
          bundleZip = await readZipBody(req);
          document = bundleZip;
        } else {
          document = await readJsonBody(req);
        }
        const job: StoredJob = {
          id: randomUUID(),
          status: "verifying",
          progress: 5,
          component: "okkey",
          fromVersion: "",
          toVersion: "",
        };
        jobs.set(job.id, job);
        active = true;
        void execute(job, document, bundleZip).finally(() => {
          active = false;
        });
        send(res, 202, { job: publicJob(job) });
        return;
      }
      const match = /^\/v1\/jobs\/([0-9a-f-]{36})$/i.exec(url.pathname);
      if (req.method === "GET" && match) {
        const job = jobs.get(match[1] ?? "");
        if (!job) {
          send(res, 404, { error: "NOT_FOUND", message: "Update job not found" });
          return;
        }
        send(res, 200, { job: publicJob(job) });
        return;
      }
      send(res, 404, { error: "NOT_FOUND", message: "Route not found" });
    } catch (error) {
      if (isSystemUpdateError(error)) {
        send(res, error.statusCode, { error: error.code, message: error.message });
        return;
      }
      send(res, 500, { error: "APPLY_FAILED", message: "Update agent failed" });
    }
  }

  return {
    handler: handle,
    jobs,
    /** Test helper: wait until the in-flight job settles. */
    async settle(): Promise<void> {
      for (let attempt = 0; attempt < 50 && active; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

export function startUpdateAgentServer(options: UpdateAgentOptions & { port: number }) {
  const agent = createUpdateAgent(options);
  const server = createServer((req, res) => {
    void agent.handler(req, res);
  });
  server.listen(options.port);
  return server;
}

function singleKeyring(channel: UpdateKeyChannel, publicKeyPem: string): UpdateKeyring {
  try {
    return keyringFromPublicKeys(channel, [publicKeyPem]);
  } catch (error) {
    const keyring = keyringFromPublicKeys(channel, []);
    keyring.problems.push(error instanceof Error ? error.message : "trusted public key is invalid");
    return keyring;
  }
}

const TRUST_FAILURE_CODES = new Set([
  "TRUST_KEY_UNKNOWN",
  "TRUST_KEY_MISSING",
  "SIGNATURE_INVALID",
  "KEY_REVOKED",
]);

/** Explain rejected rollover / revocation statements when the package check then fails. */
function withRejectedStatements(error: unknown, rejected: string): unknown {
  if (!rejected || !isSystemUpdateError(error) || !TRUST_FAILURE_CODES.has(error.code)) {
    return error;
  }
  return new SystemUpdateError(
    error.statusCode,
    error.code,
    `${error.message.replace(/\.$/, "")}. Key statements not applied: ${rejected}`,
    error.stage,
  );
}

function publicJob(job: StoredJob): UpdateJob {
  const result = applyResult(job);
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    component: job.component,
    fromVersion: job.fromVersion,
    toVersion: job.toVersion,
    ...(job.errorCode
      ? {
          errorCode: job.errorCode,
          errorMessage: job.errorMessage,
          ...(job.errorStage ? { errorStage: job.errorStage } : {}),
        }
      : {}),
    ...(job.components ? { components: job.components } : {}),
    ...(result ? { result } : {}),
  };
}

function applyResult(job: StoredJob): UpdateJob["result"] {
  if (job.errorCode === "BUNDLE_PARTIAL") {
    return {
      scope: "partial",
      coreVersion: versionOf(job, "okkey") || job.toVersion,
      enterpriseVersion: versionOf(job, "enterprise"),
    };
  }
  if (job.status !== "succeeded") {
    return undefined;
  }
  const parts = job.components ?? [];
  if (parts.length > 1 && parts.every((item) => item.applied)) {
    return {
      scope: "bundle",
      coreVersion: versionOf(job, "okkey"),
      enterpriseVersion: versionOf(job, "enterprise"),
    };
  }
  if (job.component === "enterprise") {
    return { scope: "enterprise", enterpriseVersion: job.toVersion };
  }
  return { scope: "core", coreVersion: job.toVersion };
}

function versionOf(job: StoredJob, component: "okkey" | "enterprise"): string {
  return job.components?.find((item) => item.component === component)?.version ?? "";
}

function authorized(req: IncomingMessage, token: string): boolean {
  const expected = token.trim();
  if (!expected) {
    return false;
  }
  const header = req.headers.authorization ?? "";
  const presented = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

/** License key material that must never appear in job errors or logs. */
function licenseKeySecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const key = (env[LICENSE_KEY_ENV] ?? "").trim();
  return key.length >= 6 ? [key] : [];
}
