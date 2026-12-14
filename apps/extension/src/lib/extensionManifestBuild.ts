/**
 * Manifest / packaging helpers for wxt.config.ts (Node) and unit tests.
 * Keep SaaS host literals here — not in browser entry modules — so isolated
 * extension bundles can omit them when Vite defines an empty SaaS URL.
 */

import {
  FIREFOX_SELFHOST_ID_ENV,
  FIREFOX_UPDATE_URL_ENV,
  ISOLATED_ENV,
  ISOLATED_SERVER_URL_ENV,
  CRX_UPDATE_URL_ENV,
} from "./extensionBuildFlags.ts";

/** Default Firefox id for AMO-listed / store builds. */
export const FIREFOX_STORE_ADDON_ID = "extension@okkey.io";

/** Default Firefox id for self-hosted (unlisted AMO) distribution. */
export const FIREFOX_SELFHOST_ADDON_ID_DEFAULT = "extension-selfhost@okkey.io";

/** Canonical SaaS origin for non-isolated (store) builds. */
export const STORE_SAAS_WEB_BASE_URL = "https://okkey.app";

export type ExtensionConnectSrcOptions = {
  isolated: boolean;
  /** Required for isolated builds — origin used in CSP connect-src. */
  isolatedServerUrl?: string;
};

/**
 * Resolve MV3 `connect-src` for the extension pages CSP.
 * Store builds keep broad http(s) so autofill / arbitrary self-hosts work.
 * Isolated builds pin connect-src to the configured server origin only.
 */
export function resolveExtensionConnectSrc(options: ExtensionConnectSrcOptions): string {
  if (!options.isolated) {
    return "'self' http: https:";
  }
  const raw = options.isolatedServerUrl?.trim() ?? "";
  if (!raw) {
    throw new Error(
      "OKKEY_EXTENSION_ISOLATED_SERVER_URL is required for isolated builds (used in CSP connect-src).",
    );
  }
  let origin: string;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `https://${raw}`;
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("unsupported scheme");
    }
    origin = url.origin;
  } catch {
    throw new Error(
      `OKKEY_EXTENSION_ISOLATED_SERVER_URL must be a valid http(s) URL: ${JSON.stringify(raw)}`,
    );
  }
  return `'self' ${origin}`;
}

export type ExtensionManifestBuildOptions = {
  isolated: boolean;
  isolatedServerUrl?: string;
  browser: string;
  firefoxSelfhostId?: string;
  firefoxUpdateUrl?: string;
  chromiumUpdateUrl?: string;
  selfhostFirefox?: boolean;
};

export type ExtensionManifestBuildResult = {
  connectSrc: string;
  saasWebBaseUrl: string;
  firefoxAddonId: string;
  updateUrl: string | undefined;
};

/**
 * Shared manifest / define inputs for wxt.config.ts and unit tests.
 */
export function resolveExtensionManifestBuild(
  options: ExtensionManifestBuildOptions,
): ExtensionManifestBuildResult {
  const connectSrc = resolveExtensionConnectSrc({
    isolated: options.isolated,
    isolatedServerUrl: options.isolatedServerUrl,
  });
  const saasWebBaseUrl = options.isolated ? "" : STORE_SAAS_WEB_BASE_URL;
  const selfhostFirefox = options.selfhostFirefox === true || Boolean(options.firefoxUpdateUrl);
  const firefoxAddonId = selfhostFirefox
    ? (options.firefoxSelfhostId?.trim() || FIREFOX_SELFHOST_ADDON_ID_DEFAULT)
    : FIREFOX_STORE_ADDON_ID;

  let updateUrl: string | undefined;
  if (options.browser === "firefox") {
    const raw = options.firefoxUpdateUrl?.trim();
    updateUrl = raw || undefined;
  } else {
    const raw = options.chromiumUpdateUrl?.trim();
    updateUrl = raw || undefined;
  }

  return { connectSrc, saasWebBaseUrl, firefoxAddonId, updateUrl };
}

export type ExtensionBuildEnv = {
  isolated: boolean;
  isolatedServerUrl: string | undefined;
  firefoxSelfhostId: string | undefined;
  firefoxUpdateUrl: string | undefined;
  chromiumUpdateUrl: string | undefined;
  selfhostFirefox: boolean;
};

/** Read packaging env vars once for wxt.config.ts. */
export function readExtensionBuildEnv(
  env: NodeJS.ProcessEnv = process.env,
): ExtensionBuildEnv {
  const isolated = env[ISOLATED_ENV] === "1";
  const firefoxUpdateUrl = env[FIREFOX_UPDATE_URL_ENV]?.trim() || undefined;
  const selfhostFirefox = env.OKKEY_EXTENSION_FIREFOX_SELFHOST === "1" || Boolean(firefoxUpdateUrl);
  return {
    isolated,
    isolatedServerUrl: env[ISOLATED_SERVER_URL_ENV]?.trim() || undefined,
    firefoxSelfhostId: env[FIREFOX_SELFHOST_ID_ENV]?.trim() || undefined,
    firefoxUpdateUrl,
    chromiumUpdateUrl: env[CRX_UPDATE_URL_ENV]?.trim() || undefined,
    selfhostFirefox,
  };
}
