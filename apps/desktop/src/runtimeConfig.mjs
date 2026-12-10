/**
 * Builds the desktop webview runtime config for apps/web.
 *
 * Injected as `window.__OKKEY_RUNTIME__` (same contract as Docker `config.js`).
 * Channel "Desktop" makes device fingerprints use the `desktop_app-…` prefix.
 */

import { getConfiguredServerUrl } from "./serverUrl.mjs";

export const DESKTOP_DEVICE_CHANNEL = "Desktop";

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {{ apiBaseUrl: string, channel: "Desktop" }}
 */
export function buildDesktopRuntimeConfig(env = process.env) {
  return {
    apiBaseUrl: getConfiguredServerUrl(env),
    channel: DESKTOP_DEVICE_CHANNEL,
  };
}

/**
 * JS snippet assigned to `window.__OKKEY_RUNTIME__` before the SPA boots.
 * Safe for script injection: URL is validated by getConfiguredServerUrl.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function buildDesktopRuntimeConfigScript(env = process.env) {
  const config = buildDesktopRuntimeConfig(env);
  // Values are constrained to http(s) URLs / fixed channel enum — JSON is safe.
  return `window.__OKKEY_RUNTIME__ = Object.assign(window.__OKKEY_RUNTIME__ || {}, ${JSON.stringify(
    config,
  )});`;
}
