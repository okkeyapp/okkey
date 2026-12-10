/**
 * Isolated desktop server URL accessor (TSK-85).
 *
 * Returns the configured Core API base URL for the desktop shell.
 * TSK-499 will own persisted settings / CORS / WebAuthn origin; swap this
 * module's body to that implementation with a trivial change later.
 *
 * Never accepts or returns master passwords or raw vault keys.
 */

/** Dev / local default when no env override is set. */
export const DESKTOP_DEV_API_BASE_URL = "http://localhost:4000";

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string} Absolute http(s) origin (no trailing slash), never empty.
 */
export function getConfiguredServerUrl(env = process.env) {
  const raw =
    firstNonEmpty(env.OKKEY_API_BASE_URL) ??
    firstNonEmpty(env.OKKEY_API_PUBLIC_URL) ??
    firstNonEmpty(env.VITE_API_BASE_URL);

  if (!raw) {
    return DESKTOP_DEV_API_BASE_URL;
  }

  return normalizeServerUrl(raw) ?? DESKTOP_DEV_API_BASE_URL;
}

/**
 * @param {string} raw
 * @returns {string | null}
 */
export function normalizeServerUrl(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return null;
  }
  const lowered = trimmed.toLowerCase();
  if (lowered === "undefined" || lowered === "null") {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    // Reject characters that would break JS string injection into the webview.
    if (/["\\\n\r]/.test(trimmed)) {
      return null;
    }
    const pathPart = url.pathname.replace(/\/$/, "");
    if (pathPart && pathPart !== "/") {
      return `${url.origin}${pathPart}`;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function firstNonEmpty(value) {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
