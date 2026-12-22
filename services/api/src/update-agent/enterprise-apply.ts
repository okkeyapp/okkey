import { SystemUpdateError } from "../system-updates/errors.ts";
import {
  COMPOSE_IMAGE_ENV_KEYS,
  ENTERPRISE_COMPOSE_SERVICES,
  ENTERPRISE_IMAGE_SERVICES,
  type OfflinePackagePayload,
  type RegistryAccessHint,
  type RegistryPullCredentials,
} from "../system-updates/package-format.ts";
import { coreSatisfiesMinimum } from "../system-updates/versions.ts";
import {
  assertIsolatedImagePresent,
  imageRepository,
  mentionsRestoreOutcome,
  replaceFailureMessage,
  setEnvValue,
  stripRestoreOutcome,
  type ServiceContainer,
  type UpdateApplyEngine,
} from "./apply.ts";
import {
  prepareApplyCosignOfflineMaterial,
  type CosignOfflineMaterial,
} from "./cosign-offline.ts";
import {
  verifyPackageImageSignatures,
  type CosignRunner,
  type VerifiedImageDigests,
} from "./cosign-verify.ts";
import { LICENSE_KEY_ENV, resolveEnterprisePullCredentials } from "./license-registry-token.ts";
import { createUpdateAgentLogger, type UpdateAgentLogger } from "./log.ts";
import { credentialSecrets, scrubSecrets } from "./registry-auth.ts";

type EnterpriseTarget = {
  packageService: (typeof ENTERPRISE_IMAGE_SERVICES)[number];
  composeService: (typeof ENTERPRISE_COMPOSE_SERVICES)[(typeof ENTERPRISE_IMAGE_SERVICES)[number]];
  container: ServiceContainer;
  image: string;
};

/**
 * Apply a verified enterprise package.
 * Callers must verify the package signature with the enterprise trusted key first.
 * Before replacing containers, each image is cosign-verified (enterprise
 * publish identity) and pinned by digest.
 * `minCoreVersion` is checked before any tag, pull, or container change.
 * Registry credentials are passed only to the image pull.
 *
 * Package image keys stay `enterprise-api|web|worker`. Runtime replaces the
 * production compose services `api|web|worker` and writes `OKKEY_*_IMAGE`.
 */
/**
 * Enterprise air-gap cosign material uses the same conventional layout as core
 * (`OKKEY_COSIGN_OFFLINE_DIR/trusted_root.json` + `cosign/enterprise-*`).
 * Enterprise package builders live outside this repository (TSK-317).
 */
export async function applyVerifiedEnterprisePackage(input: {
  payload: OfflinePackagePayload;
  engine: UpdateApplyEngine;
  project: string;
  envFilePath: string;
  isolated: boolean;
  coreVersionHint: string;
  registryCredentials?: RegistryPullCredentials;
  /** Non-secret feed hint; exchanged for a pull token via OKKEY_LICENSE_KEY. */
  registryAccess?: RegistryAccessHint;
  /**
   * When set (from feed registryAccess), pull credentials are attached only
   * for images on this registry host.
   */
  allowedRegistry?: string;
  /** Test hook: override cosign CLI. */
  runCosign?: CosignRunner;
  /** Test hook: supply already-verified digest refs (skips cosign). */
  verifiedDigests?: VerifiedImageDigests;
  /** Test hook: absolute offline cosign material (TSK-317). */
  offlineMaterial?: CosignOfflineMaterial;
  /** Override material root; defaults to OKKEY_COSIGN_OFFLINE_DIR. */
  cosignOfflineRoot?: string;
  /** Optional air-gap zip bytes to stage cosign material from (TSK-317). */
  bundleZip?: Buffer;
  processEnv?: NodeJS.ProcessEnv;
  logger?: UpdateAgentLogger;
  /**
   * Verify signatures, local image binding, and running services, then return
   * without mutating containers or the env file.
   */
  preflightOnly?: boolean;
  /**
   * When set (bundle preflight before core is swapped), use this version for the
   * minCoreVersion gate instead of the still-running core.
   */
  assumedCoreVersion?: string;
}): Promise<void> {
  const log = input.logger ?? createUpdateAgentLogger();
  if (input.payload.component !== "enterprise") {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package is not an enterprise update");
  }
  const minimum = input.payload.minCoreVersion ?? "";
  if (!minimum) {
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Enterprise package is missing minCoreVersion");
  }
  const images = input.payload.images;
  for (const service of ENTERPRISE_IMAGE_SERVICES) {
    if (!images[service]) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", `Enterprise package is missing the ${service} image`);
    }
  }

  const assumed = input.assumedCoreVersion?.trim() ?? "";
  const coreVersion = assumed || (await resolveRunningCoreVersion(input));
  if (!coreSatisfiesMinimum(coreVersion, minimum)) {
    const running = coreVersion || "unknown";
    throw new SystemUpdateError(
      409,
      "CORE_UPDATE_REQUIRED",
      `Update core first. This enterprise package requires core ${minimum} or newer. Running core is ${running}. Nothing was changed`,
    );
  }

  const targets: EnterpriseTarget[] = [];
  for (const packageService of ENTERPRISE_IMAGE_SERVICES) {
    const composeService = ENTERPRISE_COMPOSE_SERVICES[packageService];
    const image = images[packageService];
    if (!image) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", `Enterprise package is missing the ${packageService} image`);
    }
    const container = await input.engine.findServiceContainer(input.project, composeService);
    if (!container) {
      throw new SystemUpdateError(
        409,
        "APPLY_FAILED",
        `Compose service ${composeService} is not running in project ${input.project}. Nothing was changed`,
      );
    }
    targets.push({ packageService, composeService, container, image });
  }

  const processEnv = input.processEnv ?? process.env;
  // Resolve after early guards so CORE_UPDATE_REQUIRED / missing services win first.
  // When the feed carries registryAccess, a missing OKKEY_LICENSE_KEY fails closed
  // with LICENSE_KEY_MISSING before any pull or .env rewrite.
  // Isolated/air-gap applies never exchange a license key for registry credentials
  // or touch the network (TSK-507): local images + offline cosign only.
  const registryCredentials = input.isolated
    ? undefined
    : await resolveEnterprisePullCredentials({
        existing: input.registryCredentials,
        access: input.registryAccess,
        env: processEnv,
      });
  const secrets = [
    ...credentialSecrets(registryCredentials),
    ...licenseKeySecrets(processEnv),
  ];
  const previousEnv = await input.engine.readEnvFile(input.envFilePath);

  log.log("download", "starting enterprise image download or local check", {
    component: "enterprise",
    version: input.payload.version,
    isolated: input.isolated,
  });
  for (const target of targets) {
    if (input.isolated) {
      await assertIsolatedImagePresent(input.engine, target.image);
    } else {
      await input.engine.pullImage(target.image, registryCredentials, {
        allowedRegistry:
          input.allowedRegistry?.trim() ||
          input.registryAccess?.registry ||
          registryCredentials?.server ||
          undefined,
      });
    }
  }

  const prepared =
    input.verifiedDigests === undefined
      ? await prepareApplyCosignOfflineMaterial({
          payload: input.payload,
          isolated: input.isolated,
          offlineMaterial: input.offlineMaterial,
          cosignOfflineRoot: input.cosignOfflineRoot,
          bundleZip: input.bundleZip,
          processEnv: input.processEnv,
        })
      : { material: undefined, cleanup: async () => {} };
  try {
    log.log("signature_verify", "verifying image signatures with cosign", {
      component: "enterprise",
    });
    const digests =
      input.verifiedDigests ??
      (await verifyPackageImageSignatures({
        images: Object.fromEntries(targets.map((target) => [target.packageService, target.image])),
        component: "enterprise",
        envFileContents: previousEnv,
        engine: input.engine,
        runCosign: input.runCosign,
        registryCredentials,
        isolated: input.isolated,
        offlineMaterial: prepared.material,
        processEnv,
      }));
    log.log("signature_verify", "image signature verification succeeded", {
      component: "enterprise",
      images: Object.keys(digests).length,
    });

    if (input.preflightOnly) {
      return;
    }

    let envWritten = false;
    const replaced: Array<{ rollback: () => Promise<void>; commit: () => Promise<void> }> = [];
    try {
      let next = previousEnv;
      next = setEnvValue(next, "OKKEY_ENTERPRISE_IMAGE_TAG", input.payload.imageTag);
      next = setEnvValue(next, "OKKEY_ENTERPRISE_VERSION", input.payload.version);
      for (const target of targets) {
        next = setEnvValue(next, COMPOSE_IMAGE_ENV_KEYS[target.composeService], imageRepository(target.image));
      }
      // Never persist the license key or registry pull secrets into /okkey/.env.
      if (secrets.some((secret) => secret.length >= 6 && next.includes(secret))) {
        throw new SystemUpdateError(500, "APPLY_FAILED", "Refusing to store registry credentials");
      }
      if (envGainedLicenseKey(previousEnv, next)) {
        throw new SystemUpdateError(500, "APPLY_FAILED", "Refusing to store OKKEY_LICENSE_KEY");
      }
      await input.engine.writeEnvFile(input.envFilePath, next);
      envWritten = true;

      for (const target of targets) {
        const pinned = digests[target.packageService] ?? target.image;
        replaced.push(
          await input.engine.replaceContainer(
            target.container,
            pinned,
            {
              OKKEY_ENTERPRISE_VERSION: input.payload.version,
              OKKEY_ENTERPRISE_IMAGE_TAG: input.payload.imageTag,
            },
            { requireHealthy: true },
          ),
        );
      }
      for (const item of replaced) {
        try {
          await item.commit();
        } catch {
          // The new containers are already running. A parked container can be removed later.
        }
      }
      log.log("success", "enterprise package apply succeeded", {
        component: "enterprise",
        version: input.payload.version,
      });
    } catch (error) {
      const rollbackLeftovers: string[] = [];
      if (replaced.length > 0) {
        log.log("rollback_start", "rolling back replaced enterprise services", {
          count: replaced.length,
        });
      }
      for (const item of [...replaced].reverse()) {
        try {
          await item.rollback();
        } catch (rollbackError) {
          // Keep going so a later service can still return to the previous image.
          rollbackLeftovers.push(replaceFailureMessage(rollbackError));
        }
      }
      let envRestored = !envWritten;
      if (envWritten) {
        try {
          await input.engine.writeEnvFile(input.envFilePath, previousEnv);
          envRestored = true;
        } catch {
          throw new SystemUpdateError(
            500,
            "APPLY_FAILED",
            scrubSecrets(
              "Apply failed and the previous enterprise image tags could not be restored",
              secrets,
            ),
            "rollback",
          );
        }
      }
      if (replaced.length > 0 || envWritten) {
        log.log(
          "rollback_result",
          rollbackLeftovers.length === 0 && envRestored
            ? "enterprise rollback finished"
            : "enterprise rollback incomplete",
          { leftovers: rollbackLeftovers.length, envRestored },
          rollbackLeftovers.length === 0 && envRestored ? "info" : "error",
        );
      }
      const restoreFailed = rollbackLeftovers.length > 0 || !envRestored;
      if (error instanceof SystemUpdateError) {
        if (restoreFailed) {
          throw new SystemUpdateError(
            error.statusCode,
            error.code,
            scrubSecrets(
              `${stripRestoreOutcome(error.message)}. The previous version could not be restored (${rollbackLeftovers.join("; ") || "enterprise image tags"})`,
              secrets,
            ),
            error.stage ?? "rollback",
          );
        }
        if (mentionsRestoreOutcome(error.message)) {
          throw new SystemUpdateError(
            error.statusCode,
            error.code,
            scrubSecrets(error.message, secrets),
            error.stage,
          );
        }
        const suffix = envWritten ? ". The previous version was restored." : "";
        throw new SystemUpdateError(
          error.statusCode,
          error.code,
          scrubSecrets(`${error.message}${suffix}`, secrets),
          error.stage,
        );
      }
      const message = error instanceof Error ? error.message : "apply failed";
      if (restoreFailed) {
        throw new SystemUpdateError(
          500,
          "APPLY_FAILED",
          scrubSecrets(
            `Apply failed (${message}). The previous version could not be restored (${rollbackLeftovers.join("; ") || "enterprise image tags"})`,
            secrets,
          ),
          "rollback",
        );
      }
      const restored = envWritten
        ? `Apply failed (${message}). The previous version was restored`
        : `Apply failed (${message})`;
      throw new SystemUpdateError(500, "APPLY_FAILED", scrubSecrets(restored, secrets), "failure");
    }
  } finally {
    await prepared.cleanup();
  }
}

export async function resolveRunningCoreVersion(input: {
  engine: UpdateApplyEngine;
  project: string;
  envFilePath: string;
  coreVersionHint: string;
}): Promise<string> {
  if (input.engine.readRunningCoreVersion) {
    try {
      const running = (await input.engine.readRunningCoreVersion(input.project))?.trim() ?? "";
      if (running) {
        return running;
      }
    } catch {
      // The env file and the process hint still name the installed core.
    }
  }
  const file = await input.engine.readEnvFile(input.envFilePath);
  const tag = readEnvValue(file, "OKKEY_IMAGE_TAG");
  if (tag) {
    return tag;
  }
  return input.coreVersionHint.trim();
}

function readEnvValue(contents: string, key: string): string {
  for (const line of contents.split(/\r?\n/)) {
    if (line.startsWith(`${key}=`)) {
      return line.slice(key.length + 1).trim();
    }
  }
  return "";
}

function licenseKeySecrets(env: NodeJS.ProcessEnv): string[] {
  const key = (env[LICENSE_KEY_ENV] ?? "").trim();
  return key.length >= 6 ? [key] : [];
}

/** True when apply would newly introduce OKKEY_LICENSE_KEY into the install .env. */
function envGainedLicenseKey(previous: string, next: string): boolean {
  const before = readEnvValue(previous, LICENSE_KEY_ENV);
  const after = readEnvValue(next, LICENSE_KEY_ENV);
  return after !== "" && before === "";
}
