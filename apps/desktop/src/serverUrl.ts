/**
 * Desktop self-hosted server base URL.
 *
 * Persistence goes through Tauri IPC into the app config directory — never
 * `localStorage` on a remote web origin. Other desktop features (login/unlock)
 * should call `getServerUrl()` / `setServerUrl()` from this module.
 */

export const SERVER_URL_REQUIRED_ERROR = "Server URL is required";
export const SERVER_URL_INVALID_ERROR = "Server URL must be a valid http(s) URL";
export const SERVER_URL_HTTPS_REQUIRED_ERROR =
  "Server URL must use https (http is allowed only for localhost or 127.0.0.1)";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.trim().toLowerCase());
}

/**
 * Validate and normalize a user-entered API/server base URL.
 * - Trims whitespace and strips a trailing slash on the path root
 * - Prefers an explicit `http(s)://` scheme; otherwise prefixes `https://`
 * - Requires `https:` except for loopback hosts (`localhost`, `127.0.0.1`)
 * - Rejects credentials, hashes, and non-http(s) schemes
 * - Keeps a non-root pathname (e.g. `https://host.example/api`) when present
 */
export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(SERVER_URL_REQUIRED_ERROR);
  }

  const hasExplicitScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed);
  const withScheme = hasExplicitScheme ? trimmed : `https://${trimmed}`;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(SERVER_URL_INVALID_ERROR);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(SERVER_URL_INVALID_ERROR);
  }

  if (url.username || url.password) {
    throw new Error(SERVER_URL_INVALID_ERROR);
  }

  if (url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    throw new Error(SERVER_URL_HTTPS_REQUIRED_ERROR);
  }

  const pathPart = url.pathname.replace(/\/$/, "");
  if (pathPart && pathPart !== "/") {
    return `${url.origin}${pathPart}`;
  }
  return url.origin;
}

/** Returns null when the value is empty/whitespace; otherwise normalizes. */
export function tryNormalizeServerUrl(raw: string): string | null {
  if (!raw.trim()) {
    return null;
  }
  return normalizeServerUrl(raw);
}

export type ServerUrlStore = {
  get(): Promise<string | null>;
  set(url: string): Promise<void>;
  clear(): Promise<void>;
};

type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function resolveTauriInvoke(): TauriInvoke | null {
  const g = globalThis as {
    __TAURI__?: { core?: { invoke?: TauriInvoke } };
    __TAURI_INTERNALS__?: { invoke?: TauriInvoke };
  };
  if (typeof g.__TAURI__?.core?.invoke === "function") {
    return g.__TAURI__.core.invoke.bind(g.__TAURI__.core);
  }
  if (typeof g.__TAURI_INTERNALS__?.invoke === "function") {
    return g.__TAURI_INTERNALS__.invoke.bind(g.__TAURI_INTERNALS__);
  }
  return null;
}

const tauriStore: ServerUrlStore = {
  async get() {
    const invoke = resolveTauriInvoke();
    if (!invoke) {
      throw new Error("Tauri IPC is unavailable; cannot read the server URL");
    }
    const value = await invoke<string | null>("get_server_url");
    if (typeof value !== "string" || value.trim() === "") {
      return null;
    }
    return value;
  },
  async set(url: string) {
    const invoke = resolveTauriInvoke();
    if (!invoke) {
      throw new Error("Tauri IPC is unavailable; cannot save the server URL");
    }
    await invoke<string>("set_server_url", { url });
  },
  async clear() {
    const invoke = resolveTauriInvoke();
    if (!invoke) {
      throw new Error("Tauri IPC is unavailable; cannot clear the server URL");
    }
    await invoke<void>("clear_server_url");
  },
};

let activeStore: ServerUrlStore = tauriStore;

/** Test-only: swap the persistence backend (in-memory, etc.). */
export function __setServerUrlStoreForTests(store: ServerUrlStore | null): void {
  activeStore = store ?? tauriStore;
}

/** Read the persisted self-hosted server base URL, or `null` on first run. */
export async function getServerUrl(): Promise<string | null> {
  return activeStore.get();
}

/**
 * Validate, persist, and return the normalized server base URL.
 * Throws on validation failure.
 */
export async function setServerUrl(raw: string): Promise<string> {
  const normalized = normalizeServerUrl(raw);
  await activeStore.set(normalized);
  return normalized;
}

/** Remove the persisted server URL (next launch shows first-run settings). */
export async function clearServerUrl(): Promise<void> {
  await activeStore.clear();
}
