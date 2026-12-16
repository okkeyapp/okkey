import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:4173";
const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * README screenshot capture — not part of yarn test:browser / CI browser-e2e.
 *
 * Viewport 1440×900 at deviceScaleFactor 1 keeps each PNG well under ~1 MB while
 * matching a typical desktop README frame. Prefer refreshing with
 * `yarn screenshots:readme` after UI changes.
 */
export default defineConfig({
  testDir: here,
  testMatch: /capture-readme\.spec\.ts$/,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  outputDir: path.join(here, "test-results"),
  use: {
    baseURL,
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    trace: "off",
    screenshot: "off",
    video: "off",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [
    {
      name: "readme-chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    },
  ],
});
