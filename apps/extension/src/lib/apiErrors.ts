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
 * Genuine unreachability for offline unlock / offline vault UI: fetch /
 * transport failure, abort / timeout without an HTTP body, or 5xx (treat as
 * unreachable). Explicit 4xx answers are never unreachable.
 */
export function isServerUnreachableError(err: unknown): boolean {
  const status = apiRequestStatus(err);
  if (status !== null) {
    return status >= 500;
  }
  if (typeof DOMException !== "undefined" && err instanceof DOMException) {
    return (
      err.name === "AbortError" ||
      err.name === "TimeoutError" ||
      err.name === "NetworkError"
    );
  }
  if (err instanceof TypeError) {
    // Chromium: TypeError("Failed to fetch"); Firefox often wraps NetworkError here.
    return true;
  }
  if (!(err instanceof Error)) {
    return false;
  }
  const message = err.message.toLowerCase();
  return (
    message.includes("failed to fetch") ||
    message.includes("networkerror") ||
    message.includes("network request failed") ||
    message.includes("load failed") ||
    message.includes("econnrefused") ||
    message.includes("enotfound") ||
    message.includes("econnreset") ||
    message.includes("etimedout") ||
    message.includes("network timeout") ||
    message.includes("timeout") ||
    message.includes("aborted") ||
    message.includes("abort")
  );
}

/** i18n key for a clear offline / no-server state in the extension popup. */
export const EXTENSION_NO_SERVER_CONNECTION_I18N_KEY = "extension.vault.noServerConnection";

/**
 * Map transport / timeout / 5xx failures to the localized offline message.
 * Auth failures (401 / 403 / 404) are never remapped here — callers wipe / sign-in.
 */
export function formatExtensionPopupError(
  err: unknown,
  t: (key: string) => string,
): string {
  if (isServerUnreachableError(err)) {
    return t(EXTENSION_NO_SERVER_CONNECTION_I18N_KEY);
  }
  return err instanceof Error ? err.message : String(err);
}
