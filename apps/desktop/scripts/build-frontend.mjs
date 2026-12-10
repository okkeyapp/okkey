#!/usr/bin/env node
/**
 * Build apps/web into dist/ for the Tauri webview bundle.
 *
 * Reuses the existing web app (no forked UI). Uses Vite directly so a missing
 * sibling TypeScript project build does not block the desktop shell debug path;
 * CI still builds shared packages before `yarn build:web` / `tsc -b`.
 *
 * After the Vite build, writes `dist/config.js` from the desktop server URL
 * accessor so packaged builds get an absolute API origin + Desktop channel
 * (same `__OKKEY_RUNTIME__` contract as Docker). TSK-499 will own persisted
 * URL settings; this step only uses env/dev fallback.
 */
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DESKTOP_DEVICE_CHANNEL,
  buildDesktopRuntimeConfigScript,
} from "../src/runtimeConfig.mjs";
import { getConfiguredServerUrl } from "../src/serverUrl.mjs";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(desktopRoot, "..", "..");
const webRoot = join(repoRoot, "apps", "web");
const distConfigPath = join(webRoot, "dist", "config.js");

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

const apiBaseUrl = getConfiguredServerUrl(process.env);
const build = spawnSync("yarn", ["--cwd", webRoot, "vite", "build"], {
  cwd: repoRoot,
  stdio: "inherit",
  env: {
    ...process.env,
    VITE_API_BASE_URL: process.env.VITE_API_BASE_URL?.trim() || apiBaseUrl,
    VITE_OKKEY_DEVICE_CHANNEL: DESKTOP_DEVICE_CHANNEL,
  },
  shell: false,
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

if (!existsSync(join(webRoot, "dist"))) {
  console.error(`apps/web dist missing after vite build`);
  process.exit(1);
}

const script = `${buildDesktopRuntimeConfigScript(process.env)}\n`;
writeFileSync(distConfigPath, script, "utf8");
console.log(
  `[okkey-desktop] wrote ${distConfigPath} (apiBaseUrl=${apiBaseUrl}, channel=${DESKTOP_DEVICE_CHANNEL})`,
);
process.exit(0);
