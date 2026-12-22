/**
 * Build-time flags readable from extension runtime code.
 *
 * SaaS host is injected via `import.meta.env.OKKEY_SAAS_WEB_BASE_URL` from
 * wxt.config.ts so isolated bundles never embed the store SaaS origin.
 *
 * Do not put a SaaS host string literal in this file — isolated packaging
 * greps runtime modules for the store SaaS host.
 */

/** True when packaging the isolated / perimeter build. */
export function isIsolatedExtensionBuild(): boolean {
  try {
    if (import.meta.env.OKKEY_EXTENSION_ISOLATED === "1") {
      return true;
    }
  } catch {
    /* node tests without Vite env */
  }
  if (typeof process !== "undefined" && process.env?.OKKEY_EXTENSION_ISOLATED === "1") {
    return true;
  }
  return false;
}

/**
 * SaaS web origin for the current build (Vite-inlined in browser bundles).
 * Node unit tests set `OKKEY_SAAS_WEB_BASE_URL` in the test script env.
 */
export function resolveSaasWebBaseUrl(): string {
  try {
    const fromVite = import.meta.env.OKKEY_SAAS_WEB_BASE_URL;
    if (typeof fromVite === "string") {
      return fromVite;
    }
  } catch {
    /* node tests without Vite env */
  }
  if (typeof process !== "undefined" && typeof process.env?.OKKEY_SAAS_WEB_BASE_URL === "string") {
    return process.env.OKKEY_SAAS_WEB_BASE_URL;
  }
  return "";
}

export const ISOLATED_ENV = "OKKEY_EXTENSION_ISOLATED";
export const ISOLATED_SERVER_URL_ENV = "OKKEY_EXTENSION_ISOLATED_SERVER_URL";
export const FIREFOX_SELFHOST_ID_ENV = "OKKEY_EXTENSION_FIREFOX_SELFHOST_ID";
export const FIREFOX_UPDATE_URL_ENV = "OKKEY_EXTENSION_FIREFOX_UPDATE_URL";
export const CRX_UPDATE_URL_ENV = "OKKEY_EXTENSION_CRX_UPDATE_URL";
export const CRX_KEY_PATH_ENV = "OKKEY_EXTENSION_CRX_KEY_PATH";

/**
 * Pure helper for tests: isolated bundles must not contain a working SaaS URL
 * (`http(s)://` + store SaaS host). Ignores unrelated substrings such as i18n
 * key prefixes or demo email local-parts that are not a navigation target.
 */
export function bundleContainsSaasHost(bundleText: string): boolean {
  return /https?:\/\/okkey\.app\b/i.test(bundleText);
}
