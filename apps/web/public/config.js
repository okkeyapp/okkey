/* Default runtime config for local Vite / static preview.
 * Docker entrypoint overwrites this file from env OKKEY_API_PUBLIC_URL as:
 *   window.__OKKEY_RUNTIME__ = { apiBaseUrl: "<url>" };
 * Desktop may set window.__OKKEY_RUNTIME__ earlier via Tauri initialization_script.
 * Do not replace an already-defined object — an empty stub must not wipe apiBaseUrl
 * on reload. Empty apiBaseUrl means same-origin (production default). Local Vite uses
 * VITE_API_BASE_URL when apiBaseUrl is omitted.
 */
if (!window.__OKKEY_RUNTIME__) {
  window.__OKKEY_RUNTIME__ = {};
}
