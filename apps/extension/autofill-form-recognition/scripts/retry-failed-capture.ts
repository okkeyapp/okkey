#!/usr/bin/env node
/**
 * Retry blocked/timeout/error pages and captured pages with visibleInputCount=0.
 * Does not recapture pages that already have visible fillable inputs.
 * If a retry would demote a previously good capture (visible inputs > 0), keep the
 * previous cache + capture-status row.
 * Merges results into reports/capture-status.json. Never rewrites annotator A.
 */
import {
  existsSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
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

function visibleCountFor(pageId: string): number {
  const metaPath = path.join(pageCacheDir(pageId), "meta.json");
  if (!existsSync(metaPath)) {
    return 0;
  }
  const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { visibleInputCount?: number };
  return meta.visibleInputCount ?? 0;
}

function retryPageIds(status: CaptureStatusEntry[]): string[] {
  const ids: string[] = [];
  for (const row of status) {
    if (row.status !== "captured") {
      ids.push(row.pageId);
      continue;
    }
    if (visibleCountFor(row.pageId) <= 0) {
      ids.push(row.pageId);
    }
  }
  return ids.sort();
}

function restoreDir(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    copyFileSync(path.join(from, name), path.join(to, name));
  }
}

/**
 * After merge: never lose a previously usable capture (visible inputs > 0).
 * Restores cache files + status row from the pre-retry snapshot when needed.
 */
function keepPreviousGoodCaptures(
  beforeStatus: CaptureStatusEntry[],
  backupRoot: string,
): { restored: string[] } {
  const restored: string[] = [];
  const after = loadStatus();
  const afterById = new Map(after.map((row) => [row.pageId, row]));
  const beforeById = new Map(beforeStatus.map((row) => [row.pageId, row]));

  for (const [pageId, before] of beforeById) {
    if (before.status !== "captured") {
      continue;
    }
    const beforeVisible = (() => {
      const bakMeta = path.join(backupRoot, pageId, "meta.json");
      if (existsSync(bakMeta)) {
        return (JSON.parse(readFileSync(bakMeta, "utf8")) as { visibleInputCount?: number })
          .visibleInputCount ?? 0;
      }
      return 0;
    })();
    if (beforeVisible <= 0) {
      continue;
    }

    const current = afterById.get(pageId);
    const currentVisible = current?.status === "captured" ? visibleCountFor(pageId) : 0;
    const demoted =
      !current ||
      current.status !== "captured" ||
      currentVisible < beforeVisible ||
      currentVisible <= 0;

    if (!demoted) {
      continue;
    }

    const bakDir = path.join(backupRoot, pageId);
    if (!existsSync(bakDir)) {
      continue;
    }
    restoreDir(bakDir, pageCacheDir(pageId));
    afterById.set(pageId, { ...before });
    restored.push(pageId);
    console.log(`kept previous good capture: ${pageId} (visible ${beforeVisible})`);
  }

  const merged = [...afterById.values()].sort((a, b) => a.domain.localeCompare(b.domain));
  writeFileSync(CAPTURE_STATUS_FILE, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  return { restored };
}

/**
 * For pages that were already "captured" with 0 visible inputs: if the retry fails
 * (blocked/timeout/error) but a prior rendered cache still exists, keep status=captured
 * so we do not discard the screenshot for the blind pack.
 */
function keepPreviousRenderedOnFailedRetry(
  beforeStatus: CaptureStatusEntry[],
  retriedIds: Set<string>,
): { keptRendered: string[] } {
  const keptRendered: string[] = [];
  const after = loadStatus();
  const afterById = new Map(after.map((row) => [row.pageId, row]));
  const beforeById = new Map(beforeStatus.map((row) => [row.pageId, row]));

  for (const pageId of retriedIds) {
    const before = beforeById.get(pageId);
    const current = afterById.get(pageId);
    if (!before || before.status !== "captured") {
      continue;
    }
    if (!current || current.status === "captured") {
      continue;
    }
    // Retry failed. Keep previous rendered capture if screenshot still present.
    const shot = path.join(pageCacheDir(pageId), "screenshot.png");
    const meta = path.join(pageCacheDir(pageId), "meta.json");
    if (!existsSync(shot) || !existsSync(meta)) {
      continue;
    }
    afterById.set(pageId, { ...before, detail: `${before.detail ?? "captured"}; retry failed (${current.status}), kept previous render` });
    keptRendered.push(pageId);
    console.log(`kept previous rendered capture after failed retry: ${pageId}`);
  }

  const merged = [...afterById.values()].sort((a, b) => a.domain.localeCompare(b.domain));
  writeFileSync(CAPTURE_STATUS_FILE, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  return { keptRendered };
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
  const timeoutMs = Number(process.env.TIMEOUT_MS || 90_000);
  const waitForVisibleInputsMs = Number(process.env.WAIT_VISIBLE_MS || 35_000);
  const backupRoot = process.env.GOOD_CAPTURE_BACKUP || "/tmp/tsk19-good-capture-backup";

  console.log(
    JSON.stringify(
      {
        cacheDir: CACHE_DIR,
        retryCount: pageIds.length,
        headed,
        concurrency,
        timeoutMs,
        waitForVisibleInputsMs,
        display: process.env.DISPLAY ?? null,
        backupRoot,
      },
      null,
      2,
    ),
  );

  const beforeStatus = loadStatus();

  const merged = await captureCorpus({
    pageIds,
    skipKnownBlocked: false,
    preserveAnnotatorA: true,
    resetAnnotatorB: true,
    headed,
    ignoreHTTPSErrors: true,
    waitForVisibleInputsMs,
    timeoutMs,
    concurrency,
    mergeCaptureStatus: true,
  });

  const { restored } = keepPreviousGoodCaptures(beforeStatus, backupRoot);
  const { keptRendered } = keepPreviousRenderedOnFailedRetry(beforeStatus, new Set(pageIds));

  const finalStatus = loadStatus();
  const counts = finalStatus.reduce(
    (acc, row) => {
      acc[row.status] = (acc[row.status] ?? 0) + 1;
      return acc;
    },
    {} as Record<string, number>,
  );
  console.log("merged capture summary:", counts);
  console.log("restored good captures:", restored.length, "kept rendered on fail:", keptRendered.length);
  void merged;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
