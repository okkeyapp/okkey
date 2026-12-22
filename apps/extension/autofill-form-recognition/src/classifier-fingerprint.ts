import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { CLASSIFIER_SOURCE_FILES, PACKAGE_ROOT } from "./paths.ts";

export type ClassifierFingerprint = {
  sha256: string;
  files: Array<{ path: string; sha256: string }>;
};

/** Extension package root (`apps/extension`) — fingerprint paths are relative to it. */
const EXTENSION_ROOT = path.resolve(PACKAGE_ROOT, "..");

/**
 * Stable classifier fingerprint: relative paths under `apps/extension` so the
 * digest does not depend on the absolute checkout location.
 */
export function computeClassifierFingerprint(
  files: readonly string[] = CLASSIFIER_SOURCE_FILES,
): ClassifierFingerprint {
  const fileDigests: Array<{ path: string; sha256: string }> = [];
  const hash = createHash("sha256");
  const normalized = [...files]
    .map((filePath) => {
      const abs = path.resolve(filePath);
      return {
        abs,
        rel: path.relative(EXTENSION_ROOT, abs).split(path.sep).join("/"),
      };
    })
    .sort((a, b) => a.rel.localeCompare(b.rel));
  for (const { abs, rel } of normalized) {
    const content = readFileSync(abs);
    const fileSha = createHash("sha256").update(content).digest("hex");
    fileDigests.push({ path: rel, sha256: fileSha });
    hash.update(rel);
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }
  return {
    sha256: hash.digest("hex"),
    files: fileDigests,
  };
}
