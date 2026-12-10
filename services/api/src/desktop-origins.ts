/**
 * Tauri v2 desktop webview origins.
 *
 * Include these in `CORS_ORIGIN` and `WEBAUTHN_ORIGINS` when the desktop
 * client is expected to talk to this API. Do not use `*` for production CORS.
 *
 * Platform notes (Tauri 2 / wry):
 * - macOS often uses `tauri://localhost`
 * - Windows/Linux often use `http://tauri.localhost` or `https://tauri.localhost`
 */
export const TAURI_DESKTOP_ORIGINS = [
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
] as const;

export type TauriDesktopOrigin = (typeof TAURI_DESKTOP_ORIGINS)[number];

/** True when `origin` is one of the known Tauri desktop webview origins. */
export function isTauriDesktopOrigin(origin: string): boolean {
  return (TAURI_DESKTOP_ORIGINS as readonly string[]).includes(origin);
}
