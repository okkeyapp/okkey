/**
 * User-facing update-job error helpers.
 * Job messages stay short; Docker API paths and full container ids belong in logs only.
 */

const FULL_CONTAINER_ID = /\b(?:sha256:)?[a-f0-9]{64}\b/gi;
const CONTAINERS_PATH = /\/(?:v[\d.]+\/)?containers\/[^\s)\]"']+/gi;
const DOCKER_API_FAILURE =
  /Docker\s+(GET|POST|PUT|DELETE|HEAD)\s+\/(?:v[\d.]+\/)?[^\s]+/gi;

/** First 12 hex chars of a Docker id (with or without sha256:). */
export function shortContainerId(id: string): string {
  const hex = id.trim().replace(/^sha256:/i, "");
  return hex.slice(0, 12);
}

export type DockerPathInfo = {
  operation: string;
  containerId?: string;
  shortContainerId?: string;
};

/** Classify a Docker Engine request path for operator logs (no query string kept). */
export function describeDockerPath(path: string): DockerPathInfo {
  const bare = path.split("?")[0] ?? path;
  const versioned = bare.replace(/^\/v[\d.]+/, "");
  const rename = versioned.match(/^\/containers\/([^/]+)\/rename$/i);
  if (rename?.[1]) {
    return containerOp("rename", rename[1]);
  }
  const stop = versioned.match(/^\/containers\/([^/]+)\/stop$/i);
  if (stop?.[1]) {
    return containerOp("stop", stop[1]);
  }
  const start = versioned.match(/^\/containers\/([^/]+)\/start$/i);
  if (start?.[1]) {
    return containerOp("start", start[1]);
  }
  const inspect = versioned.match(/^\/containers\/([^/]+)\/json$/i);
  if (inspect?.[1]) {
    return containerOp("inspect", inspect[1]);
  }
  if (/^\/containers\/create$/i.test(versioned)) {
    return { operation: "create" };
  }
  const remove = versioned.match(/^\/containers\/([^/]+)$/i);
  if (remove?.[1]) {
    return containerOp("remove", remove[1]);
  }
  if (/^\/images\/create$/i.test(versioned)) {
    return { operation: "image_pull" };
  }
  return { operation: "docker_request" };
}

function containerOp(operation: string, id: string): DockerPathInfo {
  return {
    operation,
    containerId: id,
    shortContainerId: shortContainerId(id),
  };
}

/** Concise replace failure for GET /system/updates/jobs/:id. */
export function replaceServiceFailedMessage(
  service: string,
  outcome: "restored" | "not_restored" | "none",
): string {
  if (outcome === "restored") {
    return `Failed to replace the ${service} service. The previous version was restored.`;
  }
  if (outcome === "not_restored") {
    return `Failed to replace the ${service} service. The previous version could not be restored.`;
  }
  return `Failed to replace the ${service} service.`;
}

/**
 * Strip Docker API paths and full 64-hex container ids from job error text.
 * Short (12-char) ids are left alone when they appear outside /containers/ paths.
 */
export function sanitizeUserFacingJobMessage(message: string): string {
  let next = message;
  next = next.replace(DOCKER_API_FAILURE, "Docker container operation failed");
  next = next.replace(CONTAINERS_PATH, "container");
  next = next.replace(FULL_CONTAINER_ID, (match) => shortContainerId(match));
  // After shortening, drop residual Engine path fragments that still name containers.
  next = next.replace(/\/containers\/[a-f0-9]{12}\b/gi, "container");
  return next.replace(/\s{2,}/g, " ").trim();
}

/** True when a string still exposes Docker Engine internals unsuitable for job UI. */
export function containsDockerJobInternals(message: string): boolean {
  if (/\/containers\//i.test(message)) {
    return true;
  }
  if (FULL_CONTAINER_ID.test(message)) {
    FULL_CONTAINER_ID.lastIndex = 0;
    return true;
  }
  FULL_CONTAINER_ID.lastIndex = 0;
  return /Docker\s+(GET|POST|PUT|DELETE|HEAD)\s+\//i.test(message);
}
