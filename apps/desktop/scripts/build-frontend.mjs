#!/usr/bin/env node
/**
 * Build apps/web into dist/ for the Tauri webview bundle.
 *
 * Reuses the existing web app (no forked UI). Uses Vite directly so a missing
 * sibling TypeScript project build does not block the desktop shell debug path;
 * CI still builds shared packages before `yarn build:web` / `tsc -b`.
 *
 * API base URL is NOT baked into dist/config.js — the shell injects
 * `window.__OKKEY_RUNTIME__.apiBaseUrl` from persisted `getServerUrl()` at
 * runtime (TSK-499). Vite only gets `VITE_OKKEY_DEVICE_CHANNEL=Desktop` so
 * module evaluation before the inject still sees the desktop channel.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(desktopRoot, "..", "..");
const webRoot = join(repoRoot, "apps", "web");

if (!existsSync(join(webRoot, "package.json"))) {
  console.error(`apps/web not found at ${webRoot}`);
  process.exit(1);
}

const ensureWasm = spawnSync(
  process.execPath,
  [join(repoRoot, "scripts", "ensure-crypto-wasm-dist.mjs")],
  { cwd: repoRoot, stdio: "inherit", env: process.env },
);
if (ensureWasm.status !== 0) {
  process.exit(ensureWasm.status ?? 1);
}

const build = spawnSync("yarn", ["--cwd", webRoot, "vite", "build"], {
  cwd: repoRoot,
  stdio: "inherit",
  env: {
    ...process.env,
    VITE_OKKEY_DEVICE_CHANNEL: "Desktop",
  },
  shell: false,
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const prepare = spawnSync(
  process.execPath,
  [join(desktopRoot, "scripts", "prepare-server-settings.mjs")],
  {
    cwd: desktopRoot,
    stdio: "inherit",
    env: process.env,
  },
);
process.exit(prepare.status ?? 1);
