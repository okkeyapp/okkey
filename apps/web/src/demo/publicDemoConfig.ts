import { createPublicApiClient } from "../api/client";

/** Credentials from `GET /public/demo` when the server has demo mode enabled. */
export type PublicDemoConfig = {
  email: string;
  masterPassword: string;
};

export type PublicDemoState =
  | { status: "loading" }
  | { status: "disabled" }
  | { status: "enabled"; config: PublicDemoConfig };

type PublicDemoListener = () => void;

let cachedState: PublicDemoState = { status: "loading" };
let loadPromise: Promise<PublicDemoState> | null = null;
const listeners = new Set<PublicDemoListener>();

function notifyPublicDemoListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Validate a `GET /public/demo` JSON body. Extra fields (e.g. `requestId`) are ignored.
 * Returns null when demo mode should be treated as disabled.
 */
export function parsePublicDemoResponse(body: unknown): PublicDemoConfig | null {
  if (!body || typeof body !== "object") {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (record.enabled !== true) {
    return null;
  }
  const email = typeof record.email === "string" ? record.email.trim() : "";
  const masterPassword =
    typeof record.masterPassword === "string" ? record.masterPassword : "";
  if (!email || masterPassword.length === 0) {
    return null;
  }
  return { email, masterPassword };
}

async function probePublicDemo(): Promise<PublicDemoState> {
  try {
    const body = await createPublicApiClient().get<unknown>("/public/demo");
    const config = parsePublicDemoResponse(body);
    return config ? { status: "enabled", config } : { status: "disabled" };
  } catch {
    // 404, non-2xx, network error, invalid JSON → silent disable.
    return { status: "disabled" };
  }
}

/** Current snapshot (may still be `loading` before the first probe settles). */
export function getPublicDemoConfigSnapshot(): PublicDemoState {
  return cachedState;
}

/** Subscribe to demo-config cache updates (for `useSyncExternalStore`). */
export function subscribePublicDemoConfig(listener: PublicDemoListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Fetch `GET /public/demo` once and share the result across auth steps.
 * Failures and disabled payloads resolve to `{ status: "disabled" }` with no UI error.
 */
export function loadPublicDemoConfig(): Promise<PublicDemoState> {
  if (cachedState.status !== "loading") {
    return Promise.resolve(cachedState);
  }
  if (!loadPromise) {
    loadPromise = probePublicDemo().then((state) => {
      cachedState = state;
      notifyPublicDemoListeners();
      return state;
    });
  }
  return loadPromise;
}

/** Test helper: clear the shared probe cache. */
export function resetPublicDemoConfigCache(): void {
  cachedState = { status: "loading" };
  loadPromise = null;
  notifyPublicDemoListeners();
}

/** Test helper: seed the shared cache without probing the network. */
export function setPublicDemoConfigForTests(state: PublicDemoState): void {
  cachedState = state;
  loadPromise = Promise.resolve(state);
  notifyPublicDemoListeners();
}
