import { readFile, writeFile } from "node:fs/promises";

import { SystemUpdateError } from "../system-updates/errors.ts";
import {
  COMPOSE_IMAGE_ENV_KEYS,
  CORE_IMAGE_SERVICES,
  type OfflinePackagePayload,
  type RegistryPullCredentials,
} from "../system-updates/package-format.ts";
import {
  prepareApplyCosignOfflineMaterial,
  type CosignOfflineMaterial,
} from "./cosign-offline.ts";
import {
  verifyPackageImageSignatures,
  type CosignRunner,
  type VerifiedImageDigests,
} from "./cosign-verify.ts";
import { createUpdateAgentLogger, type UpdateAgentLogger } from "./log.ts";

export type ServiceContainer = {
  id: string;
  name: string;
  service: string;
  image: string;
};

export type UpdateApplyEngine = {
  pullImage(
    image: string,
    credentials?: RegistryPullCredentials,
    options?: { allowedRegistry?: string },
  ): Promise<void>;
  imageExists(image: string): Promise<boolean>;
  /**
   * Resolve a local image to `repository@sha256:…` after pull (or for an
   * already-present isolated image). Used to pin the verified digest.
   */
  resolveImageDigest?(image: string): Promise<string>;
  /**
   * Local image Id digest (hex, with or without `sha256:` prefix) when
   * RepoDigests are empty after `docker load` (TSK-317 isolated/offline).
   */
  resolveLocalImageId?(image: string): Promise<string>;
  findServiceContainer(project: string, service: string): Promise<ServiceContainer | null>;
  /** Running core version from the api container, when the engine can see it. */
  readRunningCoreVersion?(project: string): Promise<string | null>;
  replaceContainer(
    container: ServiceContainer,
    image: string,
    envUpdates: Record<string, string>,
    options?: { requireHealthy?: boolean },
  ): Promise<{
    /** Restore the previous container. */
    rollback: () => Promise<void>;
    /** Drop the parked previous container after the whole apply succeeds. */
    commit: () => Promise<void>;
  }>;
  readEnvFile(path: string): Promise<string>;
  writeEnvFile(path: string, contents: string): Promise<void>;
};

export function setEnvValue(contents: string, key: string, value: string): string {
  const lines = contents.length > 0 ? contents.split(/\r?\n/) : [];
  let found = false;
  const next = lines.map((line) => {
    if (line.startsWith(`${key}=`)) {
      found = true;
      return `${key}=${value}`;
    }
    return line;
  });
  if (!found) {
    if (next.length > 0 && next[next.length - 1] === "") {
      next.splice(next.length - 1, 0, `${key}=${value}`);
    } else {
      next.push(`${key}=${value}`);
    }
  }
  const joined = next.join("\n");
  return joined.endsWith("\n") || joined === "" ? joined : `${joined}\n`;
}

/** Drop a key so compose `${VAR:-fallback}` treats it as unset. */
export function removeEnvValue(contents: string, key: string): string {
  const lines = contents.length > 0 ? contents.split(/\r?\n/) : [];
  const next = lines.filter((line) => !line.startsWith(`${key}=`));
  if (next.length === lines.length) {
    return contents.endsWith("\n") || contents === "" ? contents : `${contents}\n`;
  }
  const joined = next.join("\n");
  return joined.endsWith("\n") || joined === "" ? joined : `${joined}\n`;
}

/** Image reference without tag or digest (repository path only). */
export function imageRepository(image: string): string {
  const digest = image.lastIndexOf("@");
  const withoutDigest = digest > 0 ? image.slice(0, digest) : image;
  const slash = withoutDigest.lastIndexOf("/");
  const colon = withoutDigest.lastIndexOf(":");
  if (colon > slash) {
    return withoutDigest.slice(0, colon);
  }
  return withoutDigest;
}

/** Handle returned when core apply defers commit (bundle transactional apply). */
export type DeferredApplyHandle = {
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
};

/**
 * Apply a verified core package. Callers must verify the package signature first.
 * Before replacing containers, each image is cosign-verified and pinned by digest.
 * A failure rolls back containers that were already replaced and leaves the env file unchanged.
 *
 * On success (standalone), writes `OKKEY_*_IMAGE` from the package and clears
 * `OKKEY_ENTERPRISE_IMAGE_TAG` / `OKKEY_ENTERPRISE_VERSION` so a later
 * `compose up` uses the core tag (enterprise metadata must not pin the tag).
 * Bundle apply sets `preserveEnterpriseRuntime` so core does not rewrite image
 * repos or clear enterprise pins before enterprise has also succeeded.
 */
export async function applyVerifiedCorePackage(input: {
  payload: OfflinePackagePayload;
  engine: UpdateApplyEngine;
  project: string;
  envFilePath: string;
  isolated: boolean;
  registryCredentials?: RegistryPullCredentials;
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
   * Replace containers and write env, but leave parked previous containers for
   * a later commit/rollback (offline bundle transactional apply).
   */
  deferCommit?: boolean;
  /**
   * When true (bundle apply onto an enterprise install), update only
   * `OKKEY_IMAGE_TAG` and do not point `OKKEY_*_IMAGE` at core repos or clear
   * enterprise pins.
   */
  preserveEnterpriseRuntime?: boolean;
}): Promise<DeferredApplyHandle | void> {
  const log = input.logger ?? createUpdateAgentLogger();
  if (input.payload.component !== "okkey") {
    throw new SystemUpdateError(
      409,
      "ENTERPRISE_APPLY_UNAVAILABLE",
      "The enterprise package was checked, but this installation cannot apply the enterprise module. Okkey was not changed",
    );
  }
  const images = input.payload.images;
  log.log("download", "starting core image download or local check", {
    component: "okkey",
    version: input.payload.version,
    isolated: input.isolated,
  });
  for (const service of CORE_IMAGE_SERVICES) {
    const image = images[service];
    if (!image) {
      throw new SystemUpdateError(400, "PACKAGE_INVALID", `Core package is missing the ${service} image`);
    }
    if (input.isolated) {
      await assertIsolatedImagePresent(input.engine, image);
    } else {
      await input.engine.pullImage(image, input.registryCredentials);
    }
  }

  const previousEnv = await input.engine.readEnvFile(input.envFilePath);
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
      component: "okkey",
    });
    const digests =
      input.verifiedDigests ??
      (await verifyPackageImageSignatures({
        images,
        component: "okkey",
        envFileContents: previousEnv,
        engine: input.engine,
        runCosign: input.runCosign,
        registryCredentials: input.registryCredentials,
        isolated: input.isolated,
        offlineMaterial: prepared.material,
        processEnv: input.processEnv,
      }));
    log.log("signature_verify", "image signature verification succeeded", {
      component: "okkey",
      images: Object.keys(digests).length,
    });

    const containers: ServiceContainer[] = [];
    for (const service of CORE_IMAGE_SERVICES) {
      const container = await input.engine.findServiceContainer(input.project, service);
      if (!container) {
        throw new SystemUpdateError(
          409,
          "APPLY_FAILED",
          `Compose service ${service} is not running in project ${input.project}. Nothing was changed`,
        );
      }
      containers.push(container);
    }

    if (input.preflightOnly) {
      return;
    }

    const preserveEnterprise = input.preserveEnterpriseRuntime === true;
    const replaced: Array<{ rollback: () => Promise<void>; commit: () => Promise<void> }> = [];
    let envWritten = false;
    try {
      for (const container of containers) {
        const image = digests[container.service] ?? images[container.service];
        if (!image) {
          throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package image disappeared");
        }
        replaced.push(
          await input.engine.replaceContainer(container, image, {
            OKKEY_VERSION: input.payload.version,
            OKKEY_IMAGE_TAG: input.payload.imageTag,
            ...(preserveEnterprise
              ? {}
              : {
                  // Clear leftover enterprise pins from a previous enterprise apply.
                  OKKEY_ENTERPRISE_VERSION: "",
                  OKKEY_ENTERPRISE_IMAGE_TAG: "",
                }),
          }),
        );
      }
      let next = setEnvValue(previousEnv, "OKKEY_IMAGE_TAG", input.payload.imageTag);
      if (!preserveEnterprise) {
        for (const service of CORE_IMAGE_SERVICES) {
          const image = images[service];
          if (!image) {
            throw new SystemUpdateError(400, "PACKAGE_INVALID", "Package image disappeared");
          }
          next = setEnvValue(next, COMPOSE_IMAGE_ENV_KEYS[service], imageRepository(image));
        }
        // Core images must not keep an enterprise tag pin from a previous enterprise apply.
        next = removeEnvValue(next, "OKKEY_ENTERPRISE_IMAGE_TAG");
        next = removeEnvValue(next, "OKKEY_ENTERPRISE_VERSION");
      }
      await input.engine.writeEnvFile(input.envFilePath, next);
      envWritten = true;

      if (input.deferCommit) {
        return {
          commit: async () => {
            for (const item of replaced) {
              try {
                await item.commit();
              } catch {
                // The new containers are already running. A parked container can be removed later.
              }
            }
            log.log("success", "core package apply committed", {
              component: "okkey",
              version: input.payload.version,
            });
          },
          rollback: async () => {
            const leftovers: string[] = [];
            for (const item of [...replaced].reverse()) {
              try {
                await item.rollback();
              } catch (rollbackError) {
                leftovers.push(replaceFailureMessage(rollbackError));
              }
            }
            if (envWritten) {
              try {
                await input.engine.writeEnvFile(input.envFilePath, previousEnv);
              } catch {
                leftovers.push("previous env file could not be restored");
              }
            }
            if (leftovers.length > 0) {
              throw new SystemUpdateError(
                500,
                "APPLY_FAILED",
                `Core rollback incomplete (${leftovers.join("; ")})`,
                "rollback",
              );
            }
          },
        };
      }

      for (const item of replaced) {
        try {
          await item.commit();
        } catch {
          // The new containers are already running. A parked container can be removed later.
        }
      }
      log.log("success", "core package apply succeeded", {
        component: "okkey",
        version: input.payload.version,
      });
    } catch (error) {
      const rollbackLeftovers: string[] = [];
      if (replaced.length > 0) {
        log.log("rollback_start", "rolling back replaced core services", {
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
      if (envWritten) {
        try {
          await input.engine.writeEnvFile(input.envFilePath, previousEnv);
        } catch {
          rollbackLeftovers.push("previous env file could not be restored");
        }
      }
      if (replaced.length > 0) {
        log.log(
          "rollback_result",
          rollbackLeftovers.length === 0
            ? "core service rollback finished"
            : "core service rollback incomplete",
          { leftovers: rollbackLeftovers.length },
          rollbackLeftovers.length === 0 ? "info" : "error",
        );
      }
      if (error instanceof SystemUpdateError) {
        if (replaced.length === 0 && rollbackLeftovers.length === 0) {
          throw error;
        }
        if (rollbackLeftovers.length > 0) {
          throw new SystemUpdateError(
            error.statusCode,
            error.code,
            `${stripRestoreOutcome(error.message)}. The previous version could not be restored (${rollbackLeftovers.join("; ")})`,
            error.stage ?? "rollback",
          );
        }
        if (mentionsRestoreOutcome(error.message)) {
          throw error;
        }
        throw new SystemUpdateError(
          error.statusCode,
          error.code,
          `${error.message}. The previous version was restored.`,
          error.stage,
        );
      }
      const message = error instanceof Error ? error.message : "apply failed";
      if (rollbackLeftovers.length > 0) {
        throw new SystemUpdateError(
          500,
          "APPLY_FAILED",
          `Apply failed (${message}). The previous version could not be restored (${rollbackLeftovers.join("; ")})`,
          "rollback",
        );
      }
      throw new SystemUpdateError(
        500,
        "APPLY_FAILED",
        `Apply failed (${message}). The previous version was restored`,
        "failure",
      );
    }
  } finally {
    await prepared.cleanup();
  }
}

/**
 * Isolated local presence check. Digest-pinned refs often have empty RepoDigests
 * after `docker load`; those are confirmed later by offline cosign + config Id bind.
 * Tag refs still require a local image under that name.
 */
export async function assertIsolatedImagePresent(
  engine: UpdateApplyEngine,
  image: string,
): Promise<void> {
  if (image.includes("@sha256:")) {
    return;
  }
  if (!(await engine.imageExists(image))) {
    throw new SystemUpdateError(
      400,
      "APPLY_FAILED",
      `Image ${image} is not present locally, and isolated mode will not download it`,
      "download",
    );
  }
}

/** True when the message already states whether the previous version was restored. */
export function mentionsRestoreOutcome(message: string): boolean {
  return (
    message.includes("was restored") ||
    message.includes("could not be restored") ||
    message.includes("Nothing was changed")
  );
}

/** Drop a trailing restore clause so a later failure can replace it. */
export function stripRestoreOutcome(message: string): string {
  return message
    .replace(/\.?\s*The previous version was restored\.?$/i, "")
    .replace(/\.?\s*The previous version could not be restored(?:\s*\([^)]*\))?\.?$/i, "")
    .trim();
}

export function replaceFailureMessage(error: unknown): string {
  if (error instanceof SystemUpdateError) {
    return error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "rollback failed";
}

export function nodeEnvFileEngine(engine: Omit<UpdateApplyEngine, "readEnvFile" | "writeEnvFile">): UpdateApplyEngine {
  return {
    ...engine,
    async readEnvFile(path: string) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : "";
        if (code === "ENOENT") {
          return "";
        }
        throw error;
      }
    },
    async writeEnvFile(path: string, contents: string) {
      await writeFile(path, contents, "utf8");
    },
  };
}
