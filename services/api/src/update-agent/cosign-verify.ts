import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SystemUpdateError } from "../system-updates/errors.ts";
import type { UpdateComponent } from "../system-updates/package-format.ts";
import { imageRepository, type UpdateApplyEngine } from "./apply.ts";
import {
  resolveCosignIdentity,
  type CosignComponent,
  type CosignIdentitySettings,
} from "./cosign-identity.ts";
import {
  buildCosignKeyVerifyArgs,
  buildCosignVerifyArgs,
  type CosignOfflineMaterial,
} from "./cosign-offline.ts";
import { resolveTrustedCosignPublicKey } from "./cosign-release-key.ts";
import {
  normalizeDigest,
  ociRepoDigestMatchesLayout,
  readOciLayoutImageDigests,
} from "./oci-layout.ts";

/** Default budget for one `cosign verify` invocation. */
export const COSIGN_VERIFY_TIMEOUT_MS = 60_000;

export type CosignRunResult = {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  missingBinary: boolean;
};

export type CosignRunner = (
  args: readonly string[],
  options: {
    timeoutMs: number;
    /** Optional short-lived registry credentials for private signature pulls. */
    registryCredentials?: {
      server: string;
      username: string;
      password: string;
    };
  },
) => Promise<CosignRunResult>;

export type VerifiedImageDigests = Record<string, string>;

/**
 * Verify every package image with the keyed/keyless cosign bridge, then return
 * digest-pinned refs (`repo@sha256:…`) to use for the container switch.
 * Both checks always run: the trusted cosign public key (embedded release key
 * or OKKEY_COSIGN_TRUSTED_PUBLIC_KEY) and the previous GitHub keyless identity.
 * Success if either trusted signature verifies. Fail closed: an invalid key
 * override, missing cosign, both checks failing, or unresolved digest aborts
 * before any container is replaced.
 *
 * Isolated/air-gap mode: requires offlineMaterial. Keyed verify uses
 * `cosign verify --key … --offline --local-image … --trusted-root …`. Keyless verify keeps
 * `cosign verify --offline --trusted-root … --local-image …`. After either
 * succeeds, bind the verified OCI layout (config digest) to the docker-loaded
 * image Id. A mismatch or missing digest rejects the update (fail closed).
 */
export async function verifyPackageImageSignatures(input: {
  images: Record<string, string>;
  component: UpdateComponent;
  envFileContents: string;
  engine: UpdateApplyEngine;
  processEnv?: NodeJS.ProcessEnv;
  runCosign?: CosignRunner;
  timeoutMs?: number;
  registryCredentials?: {
    server: string;
    username: string;
    password: string;
  };
  /** When true, use offline cosign verify against saved local images (TSK-317). */
  isolated?: boolean;
  /** Absolute offline cosign paths; required when isolated is true. */
  offlineMaterial?: CosignOfflineMaterial;
}): Promise<VerifiedImageDigests> {
  const identity = resolveCosignIdentity({
    component: input.component as CosignComponent,
    processEnv: input.processEnv,
    envFileContents: input.envFileContents,
  });
  const runCosign = input.runCosign ?? defaultCosignRunner;
  const timeoutMs = input.timeoutMs ?? COSIGN_VERIFY_TIMEOUT_MS;
  const verified: VerifiedImageDigests = {};
  const isolated = input.isolated === true;
  const keyFile = await writeTrustedCosignPublicKeyFile(input.processEnv ?? process.env);

  try {
    if (isolated) {
      const material = input.offlineMaterial;
      if (!material?.trustedRootPath || !material.localImageDirs) {
        throw signatureFailure("(offline)", "offline cosign material is required in isolated mode");
      }
      for (const [key, image] of Object.entries(input.images)) {
        if (!image) {
          continue;
        }
        const localImageDir = material.localImageDirs[key];
        if (!localImageDir) {
          throw signatureFailure(image, `offline cosign local-image dir missing for ${key}`);
        }
        await runCosignBridgeVerify({
          keyArgs: buildCosignKeyVerifyArgs({
            keyPath: keyFile.path,
            offline: { trustedRootPath: material.trustedRootPath, localImageDir },
          }),
          keylessArgs: buildCosignVerifyArgs({
            identity,
            offline: {
              trustedRootPath: material.trustedRootPath,
              localImageDir,
            },
          }),
          imageLabel: image,
          runCosign,
          timeoutMs,
          // Offline verify must not reach a registry.
          registryCredentials: undefined,
        });
        verified[key] = await bindVerifiedLocalImage({
          engine: input.engine,
          image,
          localImageDir,
        });
      }
      return verified;
    }

    for (const [key, image] of Object.entries(input.images)) {
      if (!image) {
        continue;
      }
      const digestRef = await resolveDigestRef(input.engine, image);
      await runCosignBridgeVerify({
        keyArgs: buildCosignKeyVerifyArgs({
          keyPath: keyFile.path,
          digestRef,
        }),
        keylessArgs: buildCosignVerifyArgs({
          identity,
          digestRef,
        }),
        imageLabel: image,
        runCosign,
        timeoutMs,
        registryCredentials: input.registryCredentials,
      });
      verified[key] = digestRef;
    }
    return verified;
  } finally {
    await keyFile.cleanup();
  }
}

export async function verifyDigestRef(input: {
  digestRef: string;
  /** Original package image ref for error messages (may be tag-based). */
  imageLabel: string;
  identity: CosignIdentitySettings;
  runCosign: CosignRunner;
  timeoutMs: number;
  registryCredentials?: {
    server: string;
    username: string;
    password: string;
  };
  processEnv?: NodeJS.ProcessEnv;
}): Promise<void> {
  const keyFile = await writeTrustedCosignPublicKeyFile(input.processEnv ?? process.env);
  try {
    await runCosignBridgeVerify({
      keyArgs: buildCosignKeyVerifyArgs({
        keyPath: keyFile.path,
        digestRef: input.digestRef,
      }),
      keylessArgs: buildCosignVerifyArgs({
        identity: input.identity,
        digestRef: input.digestRef,
      }),
      imageLabel: input.imageLabel,
      runCosign: input.runCosign,
      timeoutMs: input.timeoutMs,
      registryCredentials: input.registryCredentials,
    });
  } finally {
    await keyFile.cleanup();
  }
}

/**
 * Run keyed and keyless verify. Success if either trusted signature verifies.
 * Both checks always run. Fail closed only when both fail.
 */
async function runCosignBridgeVerify(input: {
  keyArgs: readonly string[];
  keylessArgs: readonly string[];
  imageLabel: string;
  runCosign: CosignRunner;
  timeoutMs: number;
  registryCredentials?: {
    server: string;
    username: string;
    password: string;
  };
}): Promise<void> {
  const keyResult = await runCosignOnce({
    args: input.keyArgs,
    runCosign: input.runCosign,
    timeoutMs: input.timeoutMs,
    registryCredentials: input.registryCredentials,
  });
  if (keyResult.missingBinary) {
    throw signatureFailure(
      input.imageLabel,
      "cosign verifier unavailable (not on PATH and Docker cosign runner failed)",
    );
  }
  const keylessResult = await runCosignOnce({
    args: input.keylessArgs,
    runCosign: input.runCosign,
    timeoutMs: input.timeoutMs,
    registryCredentials: input.registryCredentials,
  });
  if (keylessResult.missingBinary) {
    throw signatureFailure(
      input.imageLabel,
      "cosign verifier unavailable (not on PATH and Docker cosign runner failed)",
    );
  }
  if (keyResult.ok || keylessResult.ok) {
    return;
  }
  if (keyResult.timedOut || keylessResult.timedOut) {
    throw signatureFailure(input.imageLabel, "cosign verify timed out");
  }
  throw signatureFailure(input.imageLabel);
}

async function runCosignOnce(input: {
  args: readonly string[];
  runCosign: CosignRunner;
  timeoutMs: number;
  registryCredentials?: {
    server: string;
    username: string;
    password: string;
  };
}): Promise<CosignRunResult> {
  return await input.runCosign(input.args, {
    timeoutMs: input.timeoutMs,
    registryCredentials: input.registryCredentials,
  });
}

async function writeTrustedCosignPublicKeyFile(processEnv: NodeJS.ProcessEnv): Promise<{
  path: string;
  cleanup: () => Promise<void>;
}> {
  const publicKeyPem = resolveTrustedCosignPublicKey(processEnv);
  const dir = await mkdtemp(path.join(tmpdir(), "okkey-cosign-pub-"));
  const keyPath = path.join(dir, "cosign.pub");
  await writeFile(keyPath, publicKeyPem, { encoding: "utf8", mode: 0o644 });
  return {
    path: keyPath,
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

export function signatureFailure(image: string, detail?: string): SystemUpdateError {
  const suffix = detail ? ` (${detail})` : "";
  return new SystemUpdateError(
    400,
    "IMAGE_SIGNATURE_INVALID",
    `image signature verification failed: ${image}${suffix}`,
  );
}

/**
 * After offline cosign verify of a `cosign save` directory, bind the verified
 * OCI layout to the docker-loaded image and return a pin Docker can start.
 *
 * - Reads config + manifest (+ ancestor index) digests from the verified layout.
 * - When the package image is `repo@sha256:…`, that digest must equal the
 *   verified platform manifest or a linked ancestor index digest.
 * - Requires a local docker image whose Id equals the OCI config digest
 *   (fail closed on mismatch / missing image). After `docker load`, RepoDigests
 *   are often empty, so digest refs are resolved by config Id — not RepoDigest.
 * - When a same-repo RepoDigest is present, accept the platform manifest digest
 *   **or** an ancestor image-index digest that links to that platform manifest
 *   (sha256-verified in the layout). Never accept an unbound digest.
 * - Pins by the matching same-repo RepoDigest when present; otherwise by
 *   verified image Id (other-repo RepoDigests are ignored).
 */
export async function bindVerifiedLocalImage(input: {
  engine: UpdateApplyEngine;
  image: string;
  localImageDir: string;
}): Promise<string> {
  let oci;
  try {
    oci = await readOciLayoutImageDigests(input.localImageDir);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "OCI layout unreadable";
    throw signatureFailure(input.image, `verified image digests unavailable (${detail})`);
  }
  if (!oci.configDigest || !oci.manifestDigest) {
    throw signatureFailure(input.image, "verified image digests unavailable");
  }

  const packageDigest = packageImageDigest(input.image);
  if (packageDigest && !ociRepoDigestMatchesLayout(oci, packageDigest)) {
    throw signatureFailure(
      input.image,
      "package digest does not match the verified cosign-save manifest",
    );
  }

  if (!input.engine.resolveLocalImageId) {
    throw signatureFailure(input.image, "local image Id could not be resolved after offline verify");
  }
  const localId = await resolveVerifiedLocalImageId(input.engine, input.image, oci.configDigest);
  if (localId !== oci.configDigest) {
    throw signatureFailure(
      input.image,
      "loaded image does not match the verified cosign-save artifact (config digest mismatch)",
    );
  }

  // When a same-repo RepoDigest exists, require a digest linked to the verified layout.
  if (input.engine.resolveImageDigest) {
    try {
      const digestRef = (await input.engine.resolveImageDigest(input.image)).trim();
      const at = digestRef.lastIndexOf("@");
      const digestRepo = at > 0 ? digestRef.slice(0, at) : "";
      const repoDigest = at > 0 ? normalizeDigest(digestRef.slice(at + 1)) : "";
      const repo = imageRepository(input.image);
      // Only pin by RepoDigest when the repository matches the package image
      // (TSK-507). Other-repo digests fall through to the verified image Id.
      if (digestRepo === repo && repoDigest) {
        if (!ociRepoDigestMatchesLayout(oci, repoDigest)) {
          throw signatureFailure(
            input.image,
            "loaded image RepoDigest does not match the verified cosign-save manifest",
          );
        }
        // Pin to the RepoDigest Docker already has (index or platform manifest).
        return `${repo}@${repoDigest}`;
      }
    } catch (error) {
      if (error instanceof SystemUpdateError && error.code === "IMAGE_SIGNATURE_INVALID") {
        throw error;
      }
      // Empty RepoDigests after docker load, or only other-repo digests — pin by Id.
    }
  }

  // Docker Engine accepts the image Id (config digest) as the create Image.
  return localId;
}

/** `sha256:…` from a package digest ref, or empty when the image is tag-based. */
export function packageImageDigest(image: string): string {
  const at = image.lastIndexOf("@");
  if (at <= 0) {
    return "";
  }
  return normalizeDigest(image.slice(at + 1));
}

/**
 * Resolve the docker-loaded image Id that must match the verified OCI config digest.
 * Prefer inspect by the package ref (tag or RepoDigest). When that fails — typical
 * after `docker load` with empty RepoDigests and a digest-pinned package ref —
 * look up the image by the verified config digest (Docker image Id) instead.
 */
async function resolveVerifiedLocalImageId(
  engine: UpdateApplyEngine,
  image: string,
  configDigest: string,
): Promise<string> {
  const resolve = engine.resolveLocalImageId!;
  try {
    const localId = normalizeImageIdDigest(await resolve(image));
    if (localId) {
      return localId;
    }
  } catch (error) {
    if (error instanceof SystemUpdateError && error.code === "IMAGE_SIGNATURE_INVALID") {
      throw error;
    }
    // Fall through to config-digest Id lookup.
  }

  try {
    const byId = normalizeImageIdDigest(await resolve(configDigest));
    if (byId) {
      return byId;
    }
  } catch (error) {
    if (error instanceof SystemUpdateError && error.code === "IMAGE_SIGNATURE_INVALID") {
      throw error;
    }
  }
  throw signatureFailure(image, "local image Id could not be resolved after offline verify");
}

/** @deprecated Use bindVerifiedLocalImage — kept name for older tests importing the helper. */
export async function resolveLocalImagePin(
  engine: UpdateApplyEngine,
  image: string,
  localImageDir?: string,
): Promise<string> {
  if (!localImageDir) {
    throw signatureFailure(image, "verified image digests unavailable");
  }
  return bindVerifiedLocalImage({ engine, image, localImageDir });
}

/** Normalize a Docker image Id to `sha256:<hex>` (accepts with or without prefix). */
export function normalizeImageIdDigest(rawId: string): string {
  return normalizeDigest(rawId);
}

export async function defaultCosignRunner(
  args: readonly string[],
  options: { timeoutMs: number },
): Promise<CosignRunResult> {
  if (!cosignOnPath()) {
    return {
      ok: false,
      exitCode: null,
      stdout: "",
      stderr: "cosign not found on PATH",
      timedOut: false,
      missingBinary: true,
    };
  }
  return await new Promise((resolve) => {
    const child = spawn("cosign", [...args], {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: CosignRunResult) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({
        ok: false,
        exitCode: null,
        stdout,
        stderr,
        timedOut: true,
        missingBinary: false,
      });
    }, options.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      const missing =
        error && typeof error === "object" && "code" in error && error.code === "ENOENT";
      finish({
        ok: false,
        exitCode: null,
        stdout,
        stderr: error instanceof Error ? error.message : "cosign failed to start",
        timedOut: false,
        missingBinary: Boolean(missing),
      });
    });
    child.on("close", (code) => {
      finish({
        ok: code === 0,
        exitCode: code,
        stdout,
        stderr,
        timedOut: false,
        missingBinary: false,
      });
    });
  });
}

export function cosignOnPath(): boolean {
  const probe = spawnSync("cosign", ["version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (probe.error && "code" in probe.error && probe.error.code === "ENOENT") {
    return false;
  }
  return probe.status === 0 || probe.status === 1;
}

async function resolveDigestRef(engine: UpdateApplyEngine, image: string): Promise<string> {
  if (image.includes("@sha256:")) {
    return image;
  }
  if (!engine.resolveImageDigest) {
    throw signatureFailure(image, "image digest could not be resolved");
  }
  try {
    const digestRef = (await engine.resolveImageDigest(image)).trim();
    if (!digestRef.includes("@sha256:")) {
      throw signatureFailure(image, "image digest could not be resolved");
    }
    // Prefer the repository from the package image so the pinned ref stays on the same name.
    const repo = imageRepository(image);
    const at = digestRef.lastIndexOf("@");
    const digest = at > 0 ? digestRef.slice(at + 1) : "";
    if (!digest.startsWith("sha256:")) {
      throw signatureFailure(image, "image digest could not be resolved");
    }
    return `${repo}@${digest}`;
  } catch (error) {
    if (error instanceof SystemUpdateError) {
      throw error;
    }
    throw signatureFailure(image, "image digest could not be resolved");
  }
}
