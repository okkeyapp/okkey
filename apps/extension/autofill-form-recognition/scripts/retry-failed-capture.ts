#!/usr/bin/env node
/**
 * Retry blocked/timeout/error pages and captured pages with visibleInputCount=0.
 * Does not recapture pages that already have visible fillable inputs.
 * Merges results into reports/capture-status.json. Never rewrites annotator A.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { captureCorpus } from "../src/capture.ts";
import { CACHE_DIR, CAPTURE_STATUS_FILE, pageCacheDir } from "../src/paths.ts";
import type { CaptureStatusEntry } from "../src/types.ts";

function loadStatus(): CaptureStatusEntry[] {
  if (!existsSync(CAPTURE_STATUS_FILE)) {
    return [];
  }
  return JSON.parse(readFileSync(CAPTURE_STATUS_FILE, "utf8")) as CaptureStatusEntry[];
}

function retryPageIds(status: CaptureStatusEntry[]): string[] {
  const ids: string[] = [];
  for (const row of status) {
    if (row.status !== "captured") {
      ids.push(row.pageId);
      continue;
    }
    const metaPath = path.join(pageCacheDir(row.pageId), "meta.json");
    if (!existsSync(metaPath)) {
      ids.push(row.pageId);
      continue;
    }
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { visibleInputCount?: number };
    if ((meta.visibleInputCount ?? 0) <= 0) {
      ids.push(row.pageId);
    }
  }
  return ids.sort();
}

async function main(): Promise<void> {
  const status = loadStatus();
  const pageIds = retryPageIds(status);
  const headed = process.argv.includes("--headed") || process.env.CORPUS_CAPTURE_HEADED === "1";
  const concurrency = Number(
    process.argv.includes("--concurrency")
      ? process.argv[process.argv.indexOf("--concurrency") + 1]
      : process.env.CONCURRENCY || 3,
  );
  const timeoutMs = Number(process.env.TIMEOUT_MS || 60_000);

  console.log(
    JSON.stringify(
      {
        cacheDir: CACHE_DIR,
        retryCount: pageIds.length,
        headed,
        concurrency,
        timeoutMs,
        display: process.env.DISPLAY ?? null,
      },
      null,
      2,
    ),
  );

  const merged = await captureCorpus({
    pageIds,
    skipKnownBlocked: false,
    preserveAnnotatorA: true,
    resetAnnotatorB: true,
    headed,
    ignoreHTTPSErrors: true,
    waitForVisibleInputsMs: 20_000,
    timeoutMs,
    concurrency,
    mergeCaptureStatus: true,
  });

  const counts = merged.reduce(
    (acc, row) => {
      acc[row.status] = (acc[row.status] ?? 0) + 1;
      return acc;
    },
    {} as Record<string, number>,
  );
  console.log("merged capture summary:", counts);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
