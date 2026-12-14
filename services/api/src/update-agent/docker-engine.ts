import http from "node:http";

import { isSystemUpdateError, SystemUpdateError } from "../system-updates/errors.ts";
import type { RegistryPullCredentials } from "../system-updates/package-format.ts";
import { imageRepository, type ServiceContainer, type UpdateApplyEngine } from "./apply.ts";
import {
  describeDockerPath,
  replaceServiceFailedMessage,
  shortContainerId,
} from "./job-errors.ts";
import { createUpdateAgentLogger, type UpdateAgentLogger } from "./log.ts";
import { credentialsForImagePull, encodeRegistryAuth } from "./registry-auth.ts";

/** Highest Docker Engine API version this agent intentionally speaks. */
export const HIGHEST_SUPPORTED_DOCKER_API_VERSION = "1.52";

export type DockerTransportResult = {
  status: number;
  body: string;
  headers?: Record<string, string>;
};

export type DockerTransport = (
  method: string,
  path: string,
  body?: string | Buffer,
  headers?: Record<string, string>,
) => Promise<DockerTransportResult>;

type ImageConfig = {
  User?: string;
  Env?: string[];
  Cmd?: string[] | null;
  Entrypoint?: string[] | null;
  WorkingDir?: string;
  Labels?: Record<string, string>;
  ExposedPorts?: Record<string, unknown> | null;
  Healthcheck?: Record<string, unknown>;
};

type ImageInspectJson = ImageConfig & {
  Id?: string;
  RepoDigests?: string[];
  Config?: ImageConfig;
};

type Inspect = {
  Id?: string;
  Name?: string;
  Image?: string;
  Config?: ImageConfig & {
    Hostname?: string;
    Image?: string;
  };
  HostConfig?: Record<string, unknown>;
  NetworkSettings?: {
    Networks?: Record<string, { Aliases?: string[] | null }>;
  };
  State?: {
    Running?: boolean;
    Status?: string;
    Health?: { Status?: string };
  };
};

type ImageInspect = {
  Id?: string;
  Config?: ImageConfig;
};

const DEFAULT_HEALTH_TIMEOUT_MS = 60_000;
const DEFAULT_HEALTH_POLL_MS = 1_000;
const CLIENT_VERSION_TOO_OLD = /client version .+ is too old/i;

export function compareDockerApiVersions(left: string, right: string): number {
  const leftParts = parseVersionParts(left);
  const rightParts = parseVersionParts(right);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index] ?? 0;
    const b = rightParts[index] ?? 0;
    if (a !== b) {
      return a < b ? -1 : 1;
    }
  }
  return 0;
}

export function pickDockerApiVersion(input: {
  apiVersion: string | null | undefined;
  minApiVersion?: string | null | undefined;
  highestSupported?: string;
}): string {
  const apiVersion = normalizeApiVersion(input.apiVersion);
  if (!apiVersion) {
    throw new SystemUpdateError(
      502,
      "APPLY_FAILED",
      "Docker Engine did not report a usable API version",
    );
  }
  const highestSupported = normalizeApiVersion(input.highestSupported) ?? HIGHEST_SUPPORTED_DOCKER_API_VERSION;
  const minApiVersion = normalizeApiVersion(input.minApiVersion);
  const chosen =
    compareDockerApiVersions(apiVersion, highestSupported) <= 0 ? apiVersion : highestSupported;
  if (minApiVersion && compareDockerApiVersions(chosen, minApiVersion) < 0) {
    throw new SystemUpdateError(
      502,
      "APPLY_FAILED",
      `No compatible Docker Engine API version (daemon ${apiVersion}, min ${minApiVersion}, supported up to ${highestSupported})`,
    );
  }
  return chosen;
}

export function isDockerClientVersionTooOld(status: number, body: string): boolean {
  return status === 400 && CLIENT_VERSION_TOO_OLD.test(body);
}

export async function negotiateDockerApiVersion(
  transport: DockerTransport,
  options?: { highestSupported?: string },
): Promise<string> {
  const fromPing = await readVersionFromPing(transport);
  if (fromPing.apiVersion) {
    return pickDockerApiVersion({
      apiVersion: fromPing.apiVersion,
      minApiVersion: fromPing.minApiVersion,
      highestSupported: options?.highestSupported,
    });
  }
  const fromVersion = await readVersionFromVersionEndpoint(transport);
  if (fromVersion.apiVersion) {
    return pickDockerApiVersion({
      apiVersion: fromVersion.apiVersion,
      minApiVersion: fromVersion.minApiVersion,
      highestSupported: options?.highestSupported,
    });
  }
  throw new SystemUpdateError(
    502,
    "APPLY_FAILED",
    "Docker Engine did not report a usable API version",
  );
}

export function createDockerApplyEngine(
  transport: DockerTransport,
  options?: {
    healthTimeoutMs?: number;
    healthPollMs?: number;
    logger?: UpdateAgentLogger;
  },
): Omit<UpdateApplyEngine, "readEnvFile" | "writeEnvFile"> {
  const healthTimeoutMs = options?.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const healthPollMs = options?.healthPollMs ?? DEFAULT_HEALTH_POLL_MS;
  const log = options?.logger ?? createUpdateAgentLogger();
  const api = createDockerApiClient(transport);
  return {
    async pullImage(
      image: string,
      credentials?: RegistryPullCredentials,
      pullOptions?: { allowedRegistry?: string },
    ) {
      const { fromImage, tag } = splitImage(image);
      const query = new URLSearchParams({ fromImage, tag });
      const auth = credentialsForImagePull(image, credentials, pullOptions?.allowedRegistry);
      const headers = auth ? { "X-Registry-Auth": encodeRegistryAuth(auth) } : undefined;
      log.log("pull", "pulling image", { image: fromImage, tag });
      let response: DockerTransportResult;
      try {
        response = await api.request("POST", `/images/create?${query.toString()}`, undefined, headers);
      } catch (error) {
        if (isSystemUpdateError(error)) {
          throw error;
        }
        log.log("pull", "image pull failed", { image: fromImage, tag }, "error");
        throw new SystemUpdateError(502, "APPLY_FAILED", `Image pull failed for ${image}`, "pull");
      }
      if (response.status >= 300 || /"error"\s*:/.test(response.body)) {
        log.log(
          "pull",
          "image pull rejected",
          { image: fromImage, tag, status: response.status },
          "error",
        );
        throw classifyImagePullFailure(image, response.status, response.body);
      }
      log.log("pull", "image pull finished", { image: fromImage, tag });
    },
    async imageExists(image: string) {
      const response = await api.request("GET", `/images/${encodeURIComponent(image)}/json`);
      return response.status === 200;
    },
    async resolveImageDigest(image: string) {
      const inspect = await inspectImageJson(api, image);
      const repo = imageRepository(image);
      const digests = Array.isArray(inspect.RepoDigests) ? inspect.RepoDigests : [];
      // Pin only by a RepoDigest whose repository matches the package image
      // (TSK-507). Digests from another host/path must not be reused.
      const matched = digests.find(
        (entry) => typeof entry === "string" && entry.startsWith(`${repo}@sha256:`),
      );
      if (!matched || typeof matched !== "string") {
        throw new SystemUpdateError(
          502,
          "APPLY_FAILED",
          `cannot resolve digest for ${image} after pull (RepoDigests empty)`,
        );
      }
      return matched;
    },
    /**
     * Image Id for isolated/offline pin when RepoDigests are empty after
     * `docker load` (TSK-317). Returns the Id with or without a `sha256:` prefix.
     */
    async resolveLocalImageId(image: string) {
      const inspect = await inspectImageJson(api, image);
      const id = typeof inspect.Id === "string" ? inspect.Id.trim() : "";
      if (!id) {
        throw new SystemUpdateError(
          502,
          "APPLY_FAILED",
          `Docker image ${image} has no Id for local pin`,
        );
      }
      return id;
    },
    async findServiceContainer(project, service) {
      const filters = encodeURIComponent(
        JSON.stringify({
          label: [
            `com.docker.compose.project=${project}`,
            `com.docker.compose.service=${service}`,
          ],
        }),
      );
      const response = await api.request("GET", `/containers/json?all=1&filters=${filters}`);
      if (response.status >= 300) {
        throw new SystemUpdateError(502, "APPLY_FAILED", "Docker could not list containers");
      }
      const list = JSON.parse(response.body) as Array<{
        Id: string;
        Names?: string[];
        Image: string;
      }>;
      const first = list[0];
      if (!first) {
        return null;
      }
      const name = (first.Names?.[0] ?? "").replace(/^\//, "");
      return { id: first.Id, name, service, image: first.Image };
    },
    async readRunningCoreVersion(project) {
      const container = await this.findServiceContainer(project, "api");
      if (!container) {
        return null;
      }
      const inspectResponse = await api.request("GET", `/containers/${container.id}/json`);
      if (inspectResponse.status !== 200) {
        return null;
      }
      try {
        const inspect = JSON.parse(inspectResponse.body) as Inspect;
        const entry = (inspect.Config?.Env ?? []).find((item) => item.startsWith("OKKEY_VERSION="));
        const value = entry?.slice("OKKEY_VERSION=".length).trim() ?? "";
        return value || null;
      } catch {
        return null;
      }
    },
    async replaceContainer(container, image, envUpdates, replaceOptions) {
      const shortId = shortContainerId(container.id);
      log.log("replace", "replacing service container", {
        service: container.service,
        containerId: shortId,
      });
      const inspectResponse = await api.request("GET", `/containers/${container.id}/json`);
      if (inspectResponse.status !== 200) {
        logDockerFailure(log, "GET", `/containers/${container.id}/json`, container.service);
        throw new SystemUpdateError(
          502,
          "APPLY_FAILED",
          replaceServiceFailedMessage(container.service, "none"),
          "replace",
        );
      }
      const inspect = JSON.parse(inspectResponse.body) as Inspect;
      const previousName = (inspect.Name ?? container.name).replace(/^\//, "");
      // Include the container id so a deferred core commit (bundle apply) does not
      // collide with a later enterprise replace that also needs an `-okkey-prev` name.
      const parkedName = `${previousName}-okkey-prev-${shortId}`;
      // Default to running when Docker omits State so rollback still restarts the service.
      const wasRunning = inspect.State?.Running ?? true;

      const oldImageRef = (inspect.Image ?? inspect.Config?.Image ?? "").trim();
      if (!oldImageRef) {
        throw new SystemUpdateError(
          502,
          "APPLY_FAILED",
          replaceServiceFailedMessage(container.service, "none"),
          "replace",
        );
      }
      const oldImage = await inspectImage(api, oldImageRef, container.service, log);
      const newImage = await inspectImage(api, image, container.service, log);

      let renamed = false;
      let createdId = "";
      try {
        // Stop, rename, create, and start are all guarded so any failure rolls back.
        await dockerAcceptNotModified(
          api,
          "POST",
          `/containers/${container.id}/stop?t=20`,
          container.service,
          log,
        );
        await dockerOk(
          api,
          "POST",
          `/containers/${container.id}/rename?name=${encodeURIComponent(parkedName)}`,
          container.service,
          log,
        );
        renamed = true;
        const created = await api.request(
          "POST",
          `/containers/create?name=${encodeURIComponent(previousName)}`,
          JSON.stringify(
            buildReplaceCreateBody({
              container: inspect,
              oldImage,
              newImage,
              imageRef: image,
              envUpdates,
            }),
          ),
        );
        if (created.status >= 300) {
          logDockerFailure(log, "POST", `/containers/create?name=${previousName}`, container.service, {
            status: created.status,
          });
          throw new SystemUpdateError(
            502,
            "APPLY_FAILED",
            replaceServiceFailedMessage(container.service, "none"),
            "replace",
          );
        }
        createdId = (JSON.parse(created.body) as { Id?: string }).Id ?? "";
        if (!createdId) {
          throw new SystemUpdateError(
            502,
            "APPLY_FAILED",
            replaceServiceFailedMessage(container.service, "none"),
            "replace",
          );
        }
        await dockerOk(api, "POST", `/containers/${createdId}/start`, container.service, log);
        if (replaceOptions?.requireHealthy) {
          log.log("health_wait", "waiting for service health", {
            service: container.service,
            containerId: shortContainerId(createdId),
          });
          await waitUntilHealthy(
            api,
            createdId,
            container.service,
            healthTimeoutMs,
            healthPollMs,
            log,
          );
        }
      } catch (error) {
        log.log(
          "rollback_start",
          "rolling back service after replace failure",
          {
            service: container.service,
            containerId: shortId,
            docker: operatorDockerDetail(error),
          },
          "warn",
        );
        const leftover = await restorePreviousContainer({
          api,
          containerId: container.id,
          createdId,
          renamed,
          previousName,
          parkedName,
          wasRunning,
          log,
          service: container.service,
        });
        if (leftover) {
          log.log(
            "rollback_result",
            "service rollback incomplete",
            { service: container.service, leftover },
            "error",
          );
          throw new SystemUpdateError(
            500,
            "APPLY_FAILED",
            `${replaceServiceFailedMessage(container.service, "not_restored")} (${leftover})`,
            "rollback",
          );
        }
        log.log("rollback_result", "service previous version restored", {
          service: container.service,
        });
        if (isSystemUpdateError(error) && error.message.startsWith("Failed to replace")) {
          throw new SystemUpdateError(
            error.statusCode,
            error.code,
            replaceServiceFailedMessage(container.service, "restored"),
            error.stage ?? "replace",
          );
        }
        throw new SystemUpdateError(
          isSystemUpdateError(error) ? error.statusCode : 502,
          isSystemUpdateError(error) ? error.code : "APPLY_FAILED",
          replaceServiceFailedMessage(container.service, "restored"),
          isSystemUpdateError(error) ? error.stage ?? "replace" : "replace",
        );
      }
      log.log("replace", "service container replaced", {
        service: container.service,
        containerId: shortContainerId(createdId || container.id),
      });
      return {
        rollback: async () => {
          log.log("rollback_step", "rolling back replaced service", {
            service: container.service,
            containerId: shortId,
          });
          const leftover = await restorePreviousContainer({
            api,
            containerId: container.id,
            createdId,
            renamed: true,
            previousName,
            parkedName,
            wasRunning,
            log,
            service: container.service,
          });
          if (leftover) {
            log.log(
              "rollback_result",
              "service rollback incomplete",
              { service: container.service, leftover },
              "error",
            );
            throw new SystemUpdateError(
              500,
              "APPLY_FAILED",
              `Rollback failed for ${container.service}. The previous version could not be restored (${leftover})`,
              "rollback",
            );
          }
          log.log("rollback_result", "service rollback finished", {
            service: container.service,
          });
        },
        commit: async () => {
          await dockerOk(
            api,
            "DELETE",
            `/containers/${container.id}?force=1`,
            container.service,
            log,
          );
        },
      };
    },
  };
}

export function unixSocketTransport(socketPath: string): DockerTransport {
  return (method, path, body, headers) =>
    new Promise((resolve, reject) => {
      const contentType =
        headers?.["Content-Type"] ?? headers?.["content-type"] ?? "application/json";
      const requestHeaders = {
        ...(headers ?? {}),
        ...(body
          ? {
              "Content-Type": contentType,
              "Content-Length": Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body),
            }
          : {}),
      };
      const request = http.request(
        {
          socketPath,
          path,
          method,
          headers: Object.keys(requestHeaders).length > 0 ? requestHeaders : undefined,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            const responseHeaders: Record<string, string> = {};
            for (const [key, value] of Object.entries(response.headers)) {
              if (typeof value === "string") {
                responseHeaders[key] = value;
              } else if (Array.isArray(value) && value[0]) {
                responseHeaders[key] = value[0];
              }
            }
            resolve({
              status: response.statusCode ?? 500,
              body: Buffer.concat(chunks).toString("utf8"),
              headers: responseHeaders,
            });
          });
        },
      );
      request.on("error", reject);
      if (body) {
        request.write(body);
      }
      request.end();
    });
}

type DockerApiClient = {
  request: DockerTransport;
};

function createDockerApiClient(transport: DockerTransport): DockerApiClient {
  let cachedVersion: string | null = null;
  let renegotiated = false;

  async function ensureVersion(): Promise<string> {
    if (!cachedVersion) {
      cachedVersion = await negotiateDockerApiVersion(transport);
    }
    return cachedVersion;
  }

  return {
    async request(method, path, body, headers) {
      const version = await ensureVersion();
      const versionedPath = `/v${version}${path}`;
      const response = await transport(method, versionedPath, body, headers);
      if (!isDockerClientVersionTooOld(response.status, response.body) || renegotiated) {
        return response;
      }
      renegotiated = true;
      cachedVersion = null;
      const nextVersion = await ensureVersion();
      return transport(method, `/v${nextVersion}${path}`, body, headers);
    },
  };
}

async function readVersionFromPing(
  transport: DockerTransport,
): Promise<{ apiVersion: string | null; minApiVersion: string | null }> {
  try {
    const response = await transport("GET", "/_ping");
    if (response.status >= 300) {
      return { apiVersion: null, minApiVersion: null };
    }
    return {
      apiVersion: headerValue(response.headers, ["API-Version", "Api-Version", "api-version"]),
      minApiVersion: headerValue(response.headers, [
        "MinAPIVersion",
        "Min-API-Version",
        "minapi-version",
        "minapiversion",
      ]),
    };
  } catch {
    return { apiVersion: null, minApiVersion: null };
  }
}

async function readVersionFromVersionEndpoint(
  transport: DockerTransport,
): Promise<{ apiVersion: string | null; minApiVersion: string | null }> {
  try {
    const response = await transport("GET", "/version");
    if (response.status >= 300 || !response.body.trim()) {
      return { apiVersion: null, minApiVersion: null };
    }
    const payload = JSON.parse(response.body) as {
      ApiVersion?: unknown;
      MinAPIVersion?: unknown;
    };
    return {
      apiVersion: typeof payload.ApiVersion === "string" ? payload.ApiVersion : null,
      minApiVersion: typeof payload.MinAPIVersion === "string" ? payload.MinAPIVersion : null,
    };
  } catch {
    return { apiVersion: null, minApiVersion: null };
  }
}

function headerValue(
  headers: Record<string, string> | undefined,
  names: string[],
): string | null {
  if (!headers) {
    return null;
  }
  const entries = Object.entries(headers);
  for (const name of names) {
    const match = entries.find(([key]) => key.toLowerCase() === name.toLowerCase());
    const value = match?.[1]?.trim();
    if (value) {
      return value.replace(/^v/i, "");
    }
  }
  return null;
}

function normalizeApiVersion(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim().replace(/^v/i, "");
  if (!/^\d+(\.\d+)*$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function parseVersionParts(version: string): number[] {
  const normalized = normalizeApiVersion(version);
  if (!normalized) {
    return [0];
  }
  return normalized.split(".").map((part) => Number(part));
}

/**
 * Env keys/values set by the user or compose: present on the container but not
 * identical to the old image Config.Env. Image defaults must not be carried forward.
 */
export function userProvidedEnv(
  containerEnv: string[],
  oldImageEnv: string[],
): Record<string, string> {
  const imageMap = envToMap(oldImageEnv);
  const provided: Record<string, string> = {};
  for (const [key, value] of Object.entries(envToMap(containerEnv))) {
    if (imageMap[key] !== value) {
      provided[key] = value;
    }
  }
  return provided;
}

/**
 * Final container Env for a replace: new image defaults, then user/compose overrides,
 * then apply-time updates. New image values win for keys that only came from images
 * (for example OKKEY_GIT_SHA).
 */
export function composeReplaceEnv(input: {
  newImageEnv: string[];
  userEnv: Record<string, string>;
  updates: Record<string, string>;
}): string[] {
  return mergeEnv(mergeEnv(input.newImageEnv, input.userEnv), input.updates);
}

export function envToMap(env: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const entry of env) {
    const eq = entry.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    map[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return map;
}

/**
 * Create-container body for an image swap.
 * Image-owned fields (WorkingDir, Entrypoint, Cmd, User, Healthcheck, ExposedPorts)
 * come from the new image. Compose/runtime fields (Hostname, Labels, mounts, networks,
 * restart, ports) come from the old container. Env is composed as above.
 */
export function buildReplaceCreateBody(input: {
  container: Inspect;
  oldImage: ImageInspect;
  newImage: ImageInspect;
  imageRef: string;
  envUpdates: Record<string, string>;
}): Record<string, unknown> {
  const containerConfig = input.container.Config ?? {};
  const newConfig = input.newImage.Config ?? {};
  const oldImageEnv = input.oldImage.Config?.Env ?? [];
  const userEnv = userProvidedEnv(containerConfig.Env ?? [], oldImageEnv);
  const networks = input.container.NetworkSettings?.Networks ?? {};
  const endpoints: Record<string, { Aliases?: string[] }> = {};
  for (const [name, network] of Object.entries(networks)) {
    endpoints[name] = { Aliases: network.Aliases ?? undefined };
  }
  const host = input.container.HostConfig ?? {};
  const body: Record<string, unknown> = {
    Hostname: containerConfig.Hostname,
    User: newConfig.User ?? "",
    Env: composeReplaceEnv({
      newImageEnv: newConfig.Env ?? [],
      userEnv,
      updates: input.envUpdates,
    }),
    Cmd: newConfig.Cmd ?? null,
    Image: input.imageRef,
    WorkingDir: newConfig.WorkingDir ?? "",
    Entrypoint: newConfig.Entrypoint ?? null,
    Labels: containerConfig.Labels ?? {},
    ExposedPorts: newConfig.ExposedPorts ?? {},
    HostConfig: {
      Binds: host.Binds,
      PortBindings: host.PortBindings,
      RestartPolicy: host.RestartPolicy,
      NetworkMode: host.NetworkMode,
      ExtraHosts: host.ExtraHosts,
      LogConfig: host.LogConfig,
      Privileged: host.Privileged,
      ReadonlyRootfs: host.ReadonlyRootfs,
      Mounts: host.Mounts,
      NanoCpus: host.NanoCpus,
      Memory: host.Memory,
    },
    NetworkingConfig: { EndpointsConfig: endpoints },
  };
  if (newConfig.Healthcheck) {
    body.Healthcheck = newConfig.Healthcheck;
  }
  return body;
}

function mergeEnv(env: string[], updates: Record<string, string>): string[] {
  const keys = new Set(Object.keys(updates));
  const kept = env.filter((entry) => !keys.has(entry.split("=", 1)[0] ?? ""));
  for (const [key, value] of Object.entries(updates)) {
    kept.push(`${key}=${value}`);
  }
  return kept;
}


async function inspectImage(
  api: DockerApiClient,
  imageRef: string,
  service: string,
  log: UpdateAgentLogger,
): Promise<ImageInspect> {
  const response = await api.request("GET", `/images/${encodeURIComponent(imageRef)}/json`);
  if (response.status !== 200) {
    log.log(
      "replace",
      "image inspect failed",
      { service, image: imageRef, status: response.status },
      "error",
    );
    throw new SystemUpdateError(
      502,
      "APPLY_FAILED",
      replaceServiceFailedMessage(service, "none"),
      "replace",
    );
  }
  try {
    return JSON.parse(response.body) as ImageInspect;
  } catch {
    throw new SystemUpdateError(
      502,
      "APPLY_FAILED",
      replaceServiceFailedMessage(service, "none"),
      "replace",
    );
  }
}

async function inspectImageJson(api: DockerApiClient, image: string): Promise<ImageInspectJson> {
  const response = await api.request("GET", `/images/${encodeURIComponent(image)}/json`);
  if (response.status !== 200) {
    throw new SystemUpdateError(
      502,
      "APPLY_FAILED",
      `Docker could not inspect image ${image} to resolve its digest`,
    );
  }
  try {
    return JSON.parse(response.body) as ImageInspectJson;
  } catch {
    throw new SystemUpdateError(
      502,
      "APPLY_FAILED",
      `Docker returned an invalid image inspect for ${image}`,
    );
  }
}

async function dockerOk(
  api: DockerApiClient,
  method: string,
  path: string,
  service: string,
  log: UpdateAgentLogger,
): Promise<void> {
  const response = await api.request(method, path);
  if (response.status >= 300) {
    logDockerFailure(log, method, path, service, { status: response.status });
    throw new SystemUpdateError(
      502,
      "APPLY_FAILED",
      replaceServiceFailedMessage(service, "none"),
      "replace",
    );
  }
}

/** Docker returns 304 when stop/start is a no-op for the current state. */
async function dockerAcceptNotModified(
  api: DockerApiClient,
  method: string,
  path: string,
  service: string,
  log: UpdateAgentLogger,
): Promise<void> {
  const response = await api.request(method, path);
  if (response.status >= 300 && response.status !== 304) {
    logDockerFailure(log, method, path, service, { status: response.status });
    throw new SystemUpdateError(
      502,
      "APPLY_FAILED",
      replaceServiceFailedMessage(service, "none"),
      "replace",
    );
  }
}

function logDockerFailure(
  log: UpdateAgentLogger,
  method: string,
  path: string,
  service: string,
  extra?: Record<string, unknown>,
): void {
  const info = describeDockerPath(path);
  log.log(
    "failure",
    "docker engine request failed",
    {
      service,
      method,
      operation: info.operation,
      ...(info.shortContainerId ? { containerId: info.shortContainerId } : {}),
      ...extra,
    },
    "error",
  );
}

function operatorDockerDetail(error: unknown): string {
  if (isSystemUpdateError(error)) {
    return error.stage ? `${error.code}:${error.stage}` : error.code;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.slice(0, 120);
  }
  return "apply failed";
}

/**
 * Undo a partial replaceContainer. Returns a leftover description when restore
 * did not fully succeed; callers must not claim "previous version was restored".
 */
async function restorePreviousContainer(input: {
  api: DockerApiClient;
  containerId: string;
  createdId: string;
  renamed: boolean;
  previousName: string;
  parkedName: string;
  wasRunning: boolean;
  log?: UpdateAgentLogger;
  service?: string;
}): Promise<string | null> {
  const leftovers: string[] = [];
  if (input.createdId) {
    input.log?.log("rollback_step", "removing replacement container", {
      service: input.service,
      containerId: shortContainerId(input.createdId),
    });
    const removed = await input.api.request("DELETE", `/containers/${input.createdId}?force=1`);
    if (removed.status >= 300 && removed.status !== 404) {
      leftovers.push("new container could not be removed");
    }
  }

  let nameRestored = !input.renamed;
  if (input.renamed) {
    input.log?.log("rollback_step", "restoring previous container name", {
      service: input.service,
      containerId: shortContainerId(input.containerId),
    });
    const renamedBack = await input.api.request(
      "POST",
      `/containers/${input.containerId}/rename?name=${encodeURIComponent(input.previousName)}`,
    );
    if (renamedBack.status >= 300) {
      leftovers.push(`previous container remains named ${input.parkedName}`);
    } else {
      nameRestored = true;
    }
  }

  if (input.wasRunning) {
    input.log?.log("rollback_step", "restarting previous container", {
      service: input.service,
      containerId: shortContainerId(input.containerId),
    });
    const started = await input.api.request("POST", `/containers/${input.containerId}/start`);
    if (started.status >= 300 && started.status !== 304) {
      leftovers.push(
        nameRestored
          ? "previous container remains stopped"
          : `previous container remains stopped as ${input.parkedName}`,
      );
    }
  }

  return leftovers.length > 0 ? leftovers.join("; ") : null;
}

async function waitUntilHealthy(
  api: DockerApiClient,
  id: string,
  service: string,
  timeoutMs: number,
  pollMs: number,
  log: UpdateAgentLogger,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const failed = () => {
    log.log(
      "health_wait",
      "service did not become healthy",
      { service, containerId: shortContainerId(id) },
      "error",
    );
    return new SystemUpdateError(
      502,
      "APPLY_FAILED",
      replaceServiceFailedMessage(service, "none"),
      "health_wait",
    );
  };
  for (;;) {
    const response = await api.request("GET", `/containers/${id}/json`);
    if (response.status !== 200) {
      throw failed();
    }
    let state: NonNullable<Inspect["State"]>;
    try {
      state = (JSON.parse(response.body) as Inspect).State ?? {};
    } catch {
      throw failed();
    }
    const health = state.Health?.Status;
    if (health === "healthy" || (!health && state.Running === true)) {
      log.log("health_wait", "service is healthy", {
        service,
        containerId: shortContainerId(id),
      });
      return;
    }
    if (health === "unhealthy" || state.Status === "exited" || state.Status === "dead") {
      throw failed();
    }
    if (Date.now() >= deadline) {
      throw failed();
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

function splitImage(image: string): { fromImage: string; tag: string } {
  const digest = image.lastIndexOf("@");
  if (digest > 0) {
    return { fromImage: image.slice(0, digest), tag: image.slice(digest + 1) };
  }
  const slash = image.lastIndexOf("/");
  const colon = image.lastIndexOf(":");
  if (colon > slash) {
    return { fromImage: image.slice(0, colon), tag: image.slice(colon + 1) };
  }
  return { fromImage: image, tag: "latest" };
}

/** Map Docker Engine pull failures to explicit registry/auth status codes (TSK-486). */
export function classifyImagePullFailure(
  image: string,
  status: number,
  body: string,
): SystemUpdateError {
  const lower = body.toLowerCase();
  const denied =
    lower.includes("denied") ||
    lower.includes("unauthorized") ||
    lower.includes("authentication required") ||
    lower.includes("insufficient_scope");
  if (status === 401 || (denied && (status === 403 || /"error"\s*:/.test(body)))) {
    return new SystemUpdateError(
      401,
      "REGISTRY_PULL_DENIED",
      `Registry denied pull for ${image}`,
      "pull",
    );
  }
  if (status === 403) {
    return new SystemUpdateError(
      403,
      "REGISTRY_PULL_FORBIDDEN",
      `Registry forbade pull for ${image}`,
      "pull",
    );
  }
  if (status === 503 || lower.includes("unavailable") || lower.includes("timeout")) {
    return new SystemUpdateError(
      503,
      "REGISTRY_PULL_UNAVAILABLE",
      `Registry was unavailable while pulling ${image}`,
      "pull",
    );
  }
  return new SystemUpdateError(502, "APPLY_FAILED", `Image pull failed for ${image}`, "pull");
}
