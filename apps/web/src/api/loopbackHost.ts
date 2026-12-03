/**
 * Loopback host aliases treated as equivalent for local self-host installs.
 * Only these two names — never arbitrary hosts from the page URL.
 */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.trim().toLowerCase());
}

/**
 * When the page and configured API base both use loopback aliases
 * (`localhost` ↔ `127.0.0.1`), rewrite the API hostname to match the page.
 * Does not change scheme, port, path, or non-loopback hosts.
 */
export function alignLoopbackApiBaseUrl(
  apiBaseUrl: string,
  pageHostname: string | undefined,
): string {
  if (!apiBaseUrl || !pageHostname || !isLoopbackHostname(pageHostname)) {
    return apiBaseUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(apiBaseUrl);
  } catch {
    return apiBaseUrl;
  }

  if (!isLoopbackHostname(parsed.hostname)) {
    return apiBaseUrl;
  }

  const targetHost = pageHostname.trim().toLowerCase();
  if (parsed.hostname.toLowerCase() === targetHost) {
    return apiBaseUrl;
  }

  parsed.hostname = targetHost;
  const pathPart = parsed.pathname.replace(/\/$/, "");
  if (pathPart && pathPart !== "/") {
    return `${parsed.origin}${pathPart}${parsed.search}${parsed.hash}`;
  }
  return `${parsed.origin}${parsed.search}${parsed.hash}`;
}
