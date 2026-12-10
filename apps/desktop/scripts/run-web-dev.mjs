#!/usr/bin/env node
/**
 * Start apps/web Vite for `tauri dev` with desktop runtime env.
 * Uses the isolated server URL accessor so TSK-499 can swap later.
 */
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { getConfiguredServerUrl } from "../src/serverUrl.mjs";
import { DESKTOP_DEVICE_CHANNEL } from "../src/runtimeConfig.mjs";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = join(desktopRoot, "..", "web");
const apiBaseUrl = getConfiguredServerUrl(process.env);

const child = spawn(
  "yarn",
  ["dev"],
  {
    cwd: webRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      VITE_API_BASE_URL: process.env.VITE_API_BASE_URL?.trim() || apiBaseUrl,
      VITE_OKKEY_DEVICE_CHANNEL: DESKTOP_DEVICE_CHANNEL,
    },
    shell: false,
  },
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
