/** Hostnames (lowercase) where the design system gallery is available outside the Vite dev server. */
const DEV_UI_ALLOWED_HOSTNAMES: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "::1",
  "d3v.okkey.io",
]);

export type DevUiAccessInput = {
  hostname: string;
  isDev: boolean;
};

/** Pure decision: is the `/dev/ui` gallery enabled for this host / build mode? */
export function isDevUiGalleryEnabled({ hostname, isDev }: DevUiAccessInput): boolean {
  if (isDev) {
    return true;
  }
  return DEV_UI_ALLOWED_HOSTNAMES.has(hostname.trim().toLowerCase());
}

/** Reads the current hostname safely (empty string when `window` is unavailable). */
export function getCurrentHostname(): string {
  if (typeof window === "undefined") {
    return "";
  }
  return window.location?.hostname ?? "";
}

/** Evaluates {@link isDevUiGalleryEnabled} for the current page and build. */
export function isDevUiGalleryEnabledForCurrentHost(): boolean {
  return isDevUiGalleryEnabled({
    hostname: getCurrentHostname(),
    isDev: import.meta.env.DEV === true,
  });
}
