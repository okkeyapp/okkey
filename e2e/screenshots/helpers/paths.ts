import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Binary README assets only — docs owner inserts `<picture>` into README later. */
export const README_ASSETS_DIR = path.resolve(here, "../../../docs/assets/readme");

export function ensureReadmeAssetsDir(): void {
  fs.mkdirSync(README_ASSETS_DIR, { recursive: true });
}

export function readmePngPath(nn: string, scene: string, theme: "light" | "dark"): string {
  return path.join(README_ASSETS_DIR, `readme-${nn}-${scene}-${theme}.png`);
}
