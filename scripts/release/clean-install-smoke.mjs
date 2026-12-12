#!/usr/bin/env node
/**
 * Ephemeral clean-install / upgrade smoke for a release candidate image.
 *
 * - Starts the candidate on an empty database, waits for /health, registers the first user.
 * - When a previous release tag exists, boots the previous image first (empty DB), then
 *   upgrades the same volumes to the candidate, re-checks /health, and registers the first user.
 *
 * Never pushes tags to GHCR. Secrets are generated at runtime and never written to git.
 *
 * Usage:
 *   node scripts/release/clean-install-smoke.mjs --version 1.0.0-beta.3 --sha <full-sha>
 *   node scripts/release/clean-install-smoke.mjs --version 1.0.0-beta.4 --tag 1.0.0-beta.4-candidate --previous-tag v1.0.0-beta.3
 */

import { spawnSync } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { candidateImageTags, resolveImageDigest } from "./lib/images.mjs";
import {
  registerFirstUser,
  waitForHealth,
} from "./lib/register-first-user.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const COMPOSE_FILE = join(ROOT, "deploy/docker/docker-compose.prod.yml");
const ENV_EXAMPLE = join(ROOT, "deploy/docker/.env.example");

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const out = {
    version: null,
    tag: null,
    sha: null,
    previousTag: null,
    out: null,
    project: `okkey-relprep-${randomBytes(3).toString("hex")}`,
    apiPort: "4400",
    webPort: "8800",
    help: false,
    skipUpgrade: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--version") out.version = argv[++i];
    else if (a === "--tag") out.tag = argv[++i];
    else if (a === "--sha") out.sha = argv[++i];
    else if (a === "--previous-tag") out.previousTag = argv[++i];
    else if (a === "--out") out.out = resolve(argv[++i]);
    else if (a === "--project") out.project = argv[++i];
    else if (a === "--api-port") out.apiPort = argv[++i];
    else if (a === "--web-port") out.webPort = argv[++i];
    else if (a === "--skip-upgrade") out.skipUpgrade = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd: opts.cwd,
    env: opts.env || process.env,
    stdio: opts.stdio || ["ignore", "pipe", "pipe"],
  });
  if (res.status !== 0) {
    const err = new Error(
      `${cmd} ${args.join(" ")} failed: ${(res.stderr || res.stdout || "").trim().slice(0, 800)}`,
    );
    err.status = res.status;
    throw err;
  }
  return res.stdout || "";
}

function genSecretHex(bytes = 32) {
  return randomBytes(bytes).toString("hex");
}

function setupCodePair() {
  const hex = randomBytes(8).toString("hex");
  const plain = hex.replace(/(.{4})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4");
  const hash = createHash("sha256").update(plain).digest("hex");
  return { plain, hash };
}

function imageTagFromReleaseTag(tag) {
  return String(tag || "").replace(/^v/, "");
}

/**
 * Write a throwaway .env for compose. Never commit this file.
 * @param {string} dest
 * @param {{ imageTag: string, apiPort: string, webPort: string, setupHash: string, setupPlain: string }} vals
 */
function writeSmokeEnv(dest, vals) {
  const base = readFileSync(ENV_EXAMPLE, "utf8");
  const overrides = {
    OKKEY_IMAGE_TAG: vals.imageTag,
    API_PORT: vals.apiPort,
    WEB_PORT: vals.webPort,
    PUBLIC_APP_URL: `http://127.0.0.1:${vals.webPort}`,
    OKKEY_API_PUBLIC_URL: `http://127.0.0.1:${vals.apiPort}`,
    CORS_ORIGIN: `http://127.0.0.1:${vals.webPort}`,
    WEBAUTHN_ORIGINS: `http://127.0.0.1:${vals.webPort}`,
    POSTGRES_PASSWORD: genSecretHex(16),
    MINIO_ROOT_PASSWORD: genSecretHex(16),
    JWT_SECRET: genSecretHex(32),
    SESSION_SECRET: genSecretHex(32),
    EMAIL_DEAD_LETTER_SEAL_KEY: genSecretHex(32),
    OKKEY_SALES_EMAIL: "release-smoke@okkey.local",
    OKKEY_SETUP_CODE_HASH: vals.setupHash,
    OKKEY_SETUP_CODE: vals.setupPlain,
    EMAIL_PROVIDER: "logger",
    DEPLOY_ENV: "dev",
    CRYPTO_ROLLOUT_MODE: "compat",
  };
  let text = base;
  for (const [key, value] of Object.entries(overrides)) {
    const re = new RegExp(`^${key}=.*$`, "m");
    if (re.test(text)) text = text.replace(re, `${key}=${value}`);
    else text += `\n${key}=${value}\n`;
  }
  writeFileSync(dest, text, "utf8");
}

/**
 * @param {{ version: string, tag: string | null, sha: string | null }} args
 */
export function resolveSmokeImageTag(args) {
  if (args.tag) return args.tag;
  const tags = candidateImageTags({
    version: args.version,
    sha: args.sha || "",
    includeFinalPin: true,
  });
  for (const tag of tags) {
    const dig = resolveImageDigest(`ghcr.io/okkeyapp/api:${tag}`);
    if (dig.digest) return tag;
  }
  return args.version.replace(/^v/, "");
}

/**
 * @param {object} args
 */
export async function runCleanInstallSmoke(args) {
  if (!existsSync(COMPOSE_FILE)) {
    throw new Error(`Missing compose file at ${COMPOSE_FILE}`);
  }
  const version = String(args.version).replace(/^v/, "");
  const imageTag = resolveSmokeImageTag({
    version,
    tag: args.tag,
    sha: args.sha,
  });
  const apiDigest = resolveImageDigest(`ghcr.io/okkeyapp/api:${imageTag}`);
  const work = mkdtempSync(join(tmpdir(), "okkey-relprep-"));
  const envPath = join(work, ".env");
  const setup = setupCodePair();
  const project = args.project;
  const apiBase = `http://127.0.0.1:${args.apiPort}`;
  /** @type {object} */
  const result = {
    ok: false,
    version,
    imageTag,
    digest: apiDigest.digest,
    commit: args.sha,
    previousTag: args.previousTag || null,
    cleanInstall: null,
    upgrade: null,
    detail: "",
    link: apiDigest.digest
      ? `https://ghcr.io/okkeyapp/api@${apiDigest.digest}`
      : "https://github.com/orgs/okkeyapp/packages/container/package/api",
  };

  const compose = (...composeArgs) =>
    run(
      "docker",
      [
        "compose",
        "-p",
        project,
        "-f",
        COMPOSE_FILE,
        "--env-file",
        envPath,
        ...composeArgs,
      ],
      { cwd: work },
    );

  const down = () => {
    try {
      compose("down", "-v", "--remove-orphans");
    } catch {
      /* best effort */
    }
  };

  try {
    // 1) Clean install: candidate on empty database + first user.
    writeSmokeEnv(envPath, {
      imageTag,
      apiPort: args.apiPort,
      webPort: args.webPort,
      setupHash: setup.hash,
      setupPlain: setup.plain,
    });
    compose("pull", "api", "worker", "web");
    compose("up", "-d");
    await waitForHealth(apiBase, { timeoutMs: 240_000 });
    const registered = await registerFirstUser({
      apiBaseUrl: apiBase,
      setupCode: setup.plain,
      email: `smoke-${randomBytes(4).toString("hex")}@okkey.local`,
      publicAppUrl: `http://127.0.0.1:${args.webPort}`,
    });
    result.cleanInstall = {
      healthOk: true,
      registeredUserId: registered.userId,
      mode: "empty-database",
    };
    down();

    // 2) Upgrade path: previous release image creates the DB, then candidate starts on it.
    const doUpgrade = Boolean(args.previousTag) && !args.skipUpgrade;
    if (doUpgrade) {
      const prevTag = imageTagFromReleaseTag(args.previousTag);
      const upgradeSetup = setupCodePair();
      writeSmokeEnv(envPath, {
        imageTag: prevTag,
        apiPort: args.apiPort,
        webPort: args.webPort,
        setupHash: upgradeSetup.hash,
        setupPlain: upgradeSetup.plain,
      });
      compose("pull", "api", "worker", "web");
      compose("up", "-d");
      await waitForHealth(apiBase, { timeoutMs: 240_000 });
      compose("stop");

      writeSmokeEnv(envPath, {
        imageTag,
        apiPort: args.apiPort,
        webPort: args.webPort,
        setupHash: upgradeSetup.hash,
        setupPlain: upgradeSetup.plain,
      });
      compose("pull", "api", "worker", "web");
      compose("up", "-d", "--force-recreate", "api", "worker", "web");
      await waitForHealth(apiBase, { timeoutMs: 240_000 });
      result.upgrade = {
        seededFrom: prevTag,
        previousHealthOk: true,
        candidateHealthOk: true,
        imageTag,
        digest: apiDigest.digest,
      };
    }

    result.ok = Boolean(
      result.cleanInstall?.registeredUserId &&
        (!doUpgrade || result.upgrade?.candidateHealthOk),
    );
    result.detail = result.ok
      ? `Smoke PASS for ghcr.io/okkeyapp/api:${imageTag} digest=${apiDigest.digest || "unknown"} commit=${args.sha || "unknown"}`
      : "Smoke did not complete all required steps";
  } catch (error) {
    result.ok = false;
    result.detail = error instanceof Error ? error.message : String(error);
  } finally {
    down();
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  if (args.out) {
    writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }
  return result;
}

function printHelp() {
  console.log(`Usage: node scripts/release/clean-install-smoke.mjs --version <semver> [options]

Options:
  --tag <image-tag>         Explicit GHCR tag (default: resolve candidate/version)
  --sha <commit>            Candidate commit SHA (reported in output)
  --previous-tag <tag>      Previous release for upgrade path (optional)
  --out <path>              Write JSON result
  --project <name>          Docker Compose project name
  --api-port / --web-port   Host ports (default 4400 / 8800)
  --skip-upgrade            Only run clean install
  --help

Does not push any tags. Secrets are ephemeral.`);
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    printHelp();
    process.exit(0);
  }
  if (!args.version) {
    printHelp();
    throw new Error("--version is required");
  }
  const result = await runCleanInstallSmoke(args);
  console.log(
    JSON.stringify({
      ok: result.ok,
      imageTag: result.imageTag,
      digest: result.digest,
      commit: result.commit,
      detail: result.detail,
    }),
  );
  if (!result.ok) process.exit(1);
}

const isDirect =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirect) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  });
}
