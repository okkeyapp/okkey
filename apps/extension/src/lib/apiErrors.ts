/**
 * Duck-typed helpers for `@okkey/api` `ApiRequestError` (`name` + `status`).
 * Extension unit tests (node:test without built dist) can load these the same
 * way as other `src/lib/*.test.ts` files.
 */

function apiRequestStatus(err: unknown): number | null {
  if (typeof err !== "object" || err === null) {
    return null;
  }
  const candidate = err as { name?: unknown; status?: unknown };
  if (candidate.name !== "ApiRequestError" || typeof candidate.status !== "number") {
    return null;
  }
  return candidate.status;
}

/** True when the API rejected the Bearer token (expired / revoked session). */
export function isUnauthorizedApiError(err: unknown): boolean {
  return apiRequestStatus(err) === 401;
}

/**
 * Server answered that the caller/device must not continue as trusted:
 * forbidden or resource/device unknown. Not a network outage.
 */
export function isRevokedOrForbiddenApiError(err: unknown): boolean {
  const status = apiRequestStatus(err);
  return status === 403 || status === 404;
}

/** 401 / 403 / 404 — wipe local session; never fail open to offline unlock. */
export function isSessionOrDeviceAuthFailure(err: unknown): boolean {
  return isUnauthorizedApiError(err) || isRevokedOrForbiddenApiError(err);
}

/**
 * Genuine unreachability for offline unlock: fetch/transport failure, abort /
 * timeout without an HTTP body, or 5xx (treat as unreachable). Explicit 4xx
 * answers are never unreachable.
 */
export function isServerUnreachableError(err: unknown): boolean {
  const status = apiRequestStatus(err);
  if (status !== null) {
    return status >= 500;
  }
  // TypeError("Failed to fetch"), DOMException AbortError, Node network errors, …
  return true;
}
