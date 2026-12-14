import { SystemUpdateError } from "../system-updates/errors.ts";
import type { VerifiedOfflineBundle } from "../system-updates/offline-bundle.ts";
import {
  applyVerifiedCorePackage,
  type DeferredApplyHandle,
  type UpdateApplyEngine,
} from "./apply.ts";
import type { CosignRunner, VerifiedImageDigests } from "./cosign-verify.ts";
import { applyVerifiedEnterprisePackage } from "./enterprise-apply.ts";
import type { CosignOfflineMaterial } from "./cosign-offline.ts";
import type { UpdateAgentLogger } from "./log.ts";

/**
 * Apply a verified offline bundle (core + enterprise).
 *
 * Preflight verifies both packages (signatures, local image resolution,
 * compatibility) before any container or `.env` mutation. Core is then applied
 * with deferred commit and without rewriting enterprise image pins; if
 * enterprise fails during swap, core is rolled back so the install is not left
 * on core images.
 */
export async function applyVerifiedOfflineBundle(input: {
  bundle: VerifiedOfflineBundle;
  engine: UpdateApplyEngine;
  project: string;
  envFilePath: string;
  isolated: boolean;
  coreVersionHint: string;
  runCosign?: CosignRunner;
  verifiedDigests?: VerifiedImageDigests;
  /** Raw air-gap zip bytes used to stage cosign offline material when present. */
  bundleZip?: Buffer;
  offlineMaterial?: CosignOfflineMaterial;
  cosignOfflineRoot?: string;
  processEnv?: NodeJS.ProcessEnv;
  logger?: UpdateAgentLogger;
}): Promise<void> {
  const shared = {
    engine: input.engine,
    project: input.project,
    envFilePath: input.envFilePath,
    isolated: input.isolated,
    runCosign: input.runCosign,
    verifiedDigests: input.verifiedDigests,
    offlineMaterial: input.offlineMaterial,
    cosignOfflineRoot: input.cosignOfflineRoot,
    bundleZip: input.bundleZip,
    processEnv: input.processEnv,
    logger: input.logger,
  };

  // Preflight both packages before replacing any image.
  await applyVerifiedCorePackage({
    ...shared,
    payload: input.bundle.core,
    preflightOnly: true,
  });
  await applyVerifiedEnterprisePackage({
    ...shared,
    payload: input.bundle.enterprise,
    coreVersionHint: input.coreVersionHint,
    assumedCoreVersion: input.bundle.core.version,
    preflightOnly: true,
  });

  const coreHandle = await applyVerifiedCorePackage({
    ...shared,
    payload: input.bundle.core,
    deferCommit: true,
    // Bundle targets an enterprise install: do not point services at core images
    // or clear enterprise pins as a side effect of the core package.
    preserveEnterpriseRuntime: true,
  });
  if (!isDeferredHandle(coreHandle)) {
    throw new SystemUpdateError(
      500,
      "APPLY_FAILED",
      "Core apply did not return a deferred commit handle for the offline bundle",
    );
  }

  try {
    await applyVerifiedEnterprisePackage({
      ...shared,
      payload: input.bundle.enterprise,
      coreVersionHint: input.coreVersionHint,
      assumedCoreVersion: input.bundle.core.version,
    });
  } catch (error) {
    try {
      await coreHandle.rollback();
    } catch (rollbackError) {
      throw bundleRollbackFailure(input.bundle, error, rollbackError);
    }
    throw bundleApplyFailure(input.bundle, error, /* coreRolledBack */ true);
  }

  await coreHandle.commit();
}

function isDeferredHandle(value: DeferredApplyHandle | void): value is DeferredApplyHandle {
  return Boolean(value && typeof value.commit === "function" && typeof value.rollback === "function");
}

function bundleApplyFailure(
  bundle: VerifiedOfflineBundle,
  error: unknown,
  coreRolledBack: boolean,
): SystemUpdateError {
  const reason = error instanceof Error ? error.message : "Enterprise apply failed";
  const cleaned = reason
    .replaceAll("Nothing was changed.", "")
    .replaceAll("Nothing was changed", "")
    .replaceAll("The previous version was restored.", "")
    .replaceAll("The previous version was restored", "")
    .replace(/\s+/g, " ")
    .trim();
  const statusCode = error instanceof SystemUpdateError ? error.statusCode : 500;
  const code = error instanceof SystemUpdateError ? error.code : "APPLY_FAILED";
  const suffix = coreRolledBack
    ? "Nothing was applied. The previous version was restored."
    : "Nothing was applied.";
  return new SystemUpdateError(
    statusCode,
    code === "BUNDLE_PARTIAL" ? "APPLY_FAILED" : code,
    `Offline bundle (Okkey ${bundle.core.version}, Enterprise ${bundle.enterprise.version}) failed. ${cleaned} ${suffix}`.trim(),
    error instanceof SystemUpdateError ? error.stage : "failure",
  );
}

function bundleRollbackFailure(
  bundle: VerifiedOfflineBundle,
  enterpriseError: unknown,
  rollbackError: unknown,
): SystemUpdateError {
  const enterpriseReason =
    enterpriseError instanceof Error ? enterpriseError.message : "Enterprise apply failed";
  const rollbackReason =
    rollbackError instanceof Error ? rollbackError.message : "core rollback failed";
  return new SystemUpdateError(
    500,
    "APPLY_FAILED",
    `Offline bundle (Okkey ${bundle.core.version}, Enterprise ${bundle.enterprise.version}) failed (${enterpriseReason}). The previous version could not be restored (${rollbackReason})`,
    "rollback",
  );
}
