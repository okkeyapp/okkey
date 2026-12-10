#!/usr/bin/env node
/**
 * Copy the desktop server-settings page into apps/web so the Tauri webview
 * can navigate to it (dev via Vite public/, packaged via dist/).
 */
import { copyFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(desktopRoot, "..", "..");
const source = join(desktopRoot, "ui", "server-settings.html");
const fileName = "okkey-desktop-server-settings.html";

const targets = [
  join(repoRoot, "apps", "web", "public", fileName),
  join(repoRoot, "apps", "web", "dist", fileName),
];

if (!existsSync(source)) {
  console.error(`Missing server settings page at ${source}`);
  process.exit(1);
}

for (const target of targets) {
  const dir = dirname(target);
  if (!existsSync(dir)) {
    // dist/ may not exist yet during beforeDevCommand; create public/ always.
    if (target.includes(`${join("web", "dist")}`)) {
      continue;
    }
    mkdirSync(dir, { recursive: true });
  }
  copyFileSync(source, target);
  console.log(`Copied server settings page → ${target}`);
}
