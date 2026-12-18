/**
 * Version bump checks for release preparation.
 * Release branches / tags should carry the target SemVer; `dev` stays 0.0.1.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkVersionMatch } from "./report.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * @param {string} ref
 * @param {{ cwd?: string }} [opts]
 * @returns {string}
 */
export function readPackageVersionAtRef(ref, opts = {}) {
  const cwd = opts.cwd || ROOT;
  const raw = execFileSync("git", ["show", `${ref}:package.json`], {
    cwd,
    encoding: "utf8",
  });
  const pkg = JSON.parse(raw);
  return String(pkg.version || "");
}

/**
 * @param {{ cwd?: string }} [opts]
 * @returns {string}
 */
export function readWorkingTreePackageVersion(opts = {}) {
  const cwd = opts.cwd || ROOT;
  const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  return String(pkg.version || "");
}

/**
 * @param {{ candidateRef: string, targetVersion: string, candidateSha?: string, cwd?: string }} args
 */
export function checkReleaseBranchVersion(args) {
  const blobRef = args.candidateSha || args.candidateRef.replace(/^origin\//, "");
  const link = `https://github.com/okkeyapp/okkey/blob/${blobRef}/package.json`;
  try {
    const actual = readPackageVersionAtRef(args.candidateRef, { cwd: args.cwd });
    const match = checkVersionMatch(args.targetVersion, actual);
    return {
      status: match.ok ? /** @type {const} */ ("PASS") : /** @type {const} */ ("FAIL"),
      link,
      detail: match.ok
        ? `package.json version is ${match.actual}`
        : `expected ${match.expected}, found ${match.actual}`,
      actual,
      expected: match.expected,
    };
  } catch (error) {
    return {
      status: /** @type {const} */ ("FAIL"),
      link,
      detail: `Could not read package.json at ${args.candidateRef}: ${error instanceof Error ? error.message : String(error)}`,
      actual: null,
      expected: String(args.targetVersion || "").replace(/^v/, ""),
    };
  }
}

/**
 * Informational note: development trunk must remain 0.0.1.
 * @param {{ cwd?: string }} [opts]
 */
export function checkDevStaysPlaceholder(opts = {}) {
  try {
    const actual = readPackageVersionAtRef("origin/dev", { cwd: opts.cwd });
    const ok = actual === "0.0.1";
    return {
      status: ok ? /** @type {const} */ ("PASS") : /** @type {const} */ ("FAIL"),
      link: "https://github.com/okkeyapp/okkey/blob/dev/package.json",
      detail: ok
        ? "origin/dev package.json stays 0.0.1"
        : `origin/dev package.json is ${actual}, expected 0.0.1`,
      actual,
    };
  } catch {
    try {
      const actual = readWorkingTreePackageVersion(opts);
      // Only meaningful when the working tree is on / tracking dev.
      return {
        status: /** @type {const} */ ("no data yet"),
        link: "https://github.com/okkeyapp/okkey/blob/dev/package.json",
        detail: `origin/dev not readable locally; working tree version is ${actual}`,
        actual,
      };
    } catch (error) {
      return {
        status: /** @type {const} */ ("no data yet"),
        link: "https://github.com/okkeyapp/okkey/blob/dev/package.json",
        detail: error instanceof Error ? error.message : String(error),
        actual: null,
      };
    }
  }
}
