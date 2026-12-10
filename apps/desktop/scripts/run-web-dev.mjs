#!/usr/bin/env node
/**
 * Start apps/web Vite for `tauri dev`.
 *
 * Copies the server-settings page, then launches Vite with
 * `VITE_OKKEY_DEVICE_CHANNEL=Desktop`. The API base URL is NOT taken from env
 * here — Tauri injects `window.__OKKEY_RUNTIME__.apiBaseUrl` from persisted
 * `getServerUrl()` (apps/desktop/src/serverUrl.ts) after first-run/settings.
 */
import { spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = join(desktopRoot, "..", "web");

const prepare = spawnSync(
  process.execPath,
  [join(desktopRoot, "scripts", "prepare-server-settings.mjs")],
  { cwd: desktopRoot, stdio: "inherit", env: process.env },
);
if (prepare.status !== 0) {
  process.exit(prepare.status ?? 1);
}

const child = spawn("yarn", ["dev"], {
  cwd: webRoot,
  stdio: "inherit",
  env: {
    ...process.env,
    VITE_OKKEY_DEVICE_CHANNEL: "Desktop",
  },
  shell: false,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
