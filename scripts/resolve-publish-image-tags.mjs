#!/usr/bin/env node
/**
 * Resolve registry image tags for Publish container images (img2).
 *
 * Tag scheme:
 *   release/<version> or hotfix/<version>
 *                          → :<version>-candidate, :<version>-<sha7>
 *                            (no :latest, no rolling :X / :X.Y)
 *   tag vX.Y.Z (clean)     → :X.Y.Z, :X.Y, :X   (:latest ONLY via manual dispatch)
 *   tag vX.Y.Z-prerelease  → :X.Y.Z-prerelease  (no rolling / :latest)
 *     e.g. v1.0.0-beta.2   → :1.0.0-beta.2 only
 *   workflow_dispatch      → explicit tag (default dev; + :latest when push_latest=true)
 *                            :dev is published only from refs/heads/dev
 *
 * Push to `dev` does not publish. The floating :dev image is workflow_dispatch
 * on refs/heads/dev only. Its OCI version is 0.0.0-dev (the image tag stays :dev).
 * Pull-request tag shapes remain for callers, but the publish workflow does not run on PRs.
 *
 * Spelling: SemVer pre-release uses **beta** (never "betta").
 */

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

/**
 * @typedef {object} ResolveContext
 * @property {string} eventName
 * @property {string} [ref]
 * @property {string} [refType]
 * @property {string} [refName]
 * @property {string} [sha]
 * @property {string} [prHeadSha]
 * @property {string|number} [prNumber]
 * @property {string} [dispatchTag]
 * @property {string|boolean} [dispatchLatest]
 * @property {string} [registry]
 * @property {string} [owner]
 */

const CLEAN_SEMVER_TAG = /^v[0-9]+\.[0-9]+\.[0-9]+$/;
const RELEASE_BRANCH =
  /^(?:release|hotfix)\/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)$/;
const DEV_CHANNEL_REF = "refs/heads/dev";

/** OCI version for the floating :dev channel. Valid SemVer, below any release. */
export const DEV_CHANNEL_IMAGE_VERSION = "0.0.0-dev";

/**
 * :dev may be pushed and signed only when workflow_dispatch runs on refs/heads/dev.
 * @param {ResolveContext} ctx
 */
export function assertDevChannelPublishRef(ctx) {
  if (ctx.eventName !== "workflow_dispatch") return;
  const tag = ctx.dispatchTag || "dev";
  if (tag !== "dev") return;
  if (ctx.ref === DEV_CHANNEL_REF) return;
  const from = ctx.ref || "an unknown ref";
  throw new Error(
    `refusing to publish or sign the :dev channel from ${from}; workflow_dispatch for :dev must run on refs/heads/dev`,
  );
}

/**
 * Drop one leading `v` from a release tag (`v9.9.9` → `9.9.9`, `v1.0.0-beta.2` → `1.0.0-beta.2`).
 * Names that are not `v` plus a digit are unchanged (`dev`, `latest`).
 * @param {string} name
 * @returns {string}
 */
export function stripLeadingReleaseV(name) {
  const raw = String(name || "");
  const tag = raw.startsWith("refs/tags/") ? raw.slice("refs/tags/".length) : raw;
  if (/^v\d/.test(tag)) return tag.slice(1);
  return tag;
}

/**
 * Git tag name when this publish is a tag push (`v9.9.9`), or null otherwise.
 * `refs/tags/…` counts even when refType was not set.
 * @param {ResolveContext} ctx
 * @returns {string|null}
 */
function gitTagName(ctx) {
  const ref = ctx.ref || "";
  if (ctx.refType !== "tag" && !ref.startsWith("refs/tags/")) return null;
  if (ctx.refName) {
    return ctx.refName.startsWith("refs/tags/")
      ? ctx.refName.slice("refs/tags/".length)
      : ctx.refName;
  }
  if (ref.startsWith("refs/tags/")) return ref.slice("refs/tags/".length);
  return "";
}

/**
 * @param {string} sha
 * @returns {string}
 */
export function short7(sha) {
  return String(sha || "").slice(0, 7);
}

/**
 * SemVer from `release/<version>` or `hotfix/<version>` (optional leading `v`).
 * @param {string} refName
 * @returns {string|null}
 */
export function releaseBranchVersion(refName) {
  const match = RELEASE_BRANCH.exec(refName || "");
  return match ? match[1] : null;
}

/**
 * @param {string} image
 * @param {ResolveContext} ctx
 * @returns {string[]}
 */
export function tagsForImage(image, ctx) {
  const eventName = ctx.eventName;
  const ref = ctx.ref || "";
  const refName = ctx.refName || "";

  if (eventName === "pull_request") {
    const revision = ctx.prHeadSha || ctx.sha || "";
    const short = short7(revision);
    const n = ctx.prNumber;
    return [`${image}:pr-${n}`, `${image}:pr-${n}-${short}`];
  }

  if (eventName === "push" && ref === "refs/heads/dev") {
    throw new Error(
      "push to dev does not publish images; run workflow_dispatch to build the :dev tag",
    );
  }

  if (eventName === "push" && /^(?:release|hotfix)\//.test(refName)) {
    const version = releaseBranchVersion(refName);
    if (!version) {
      throw new Error(
        `release/hotfix branch must be named release/<semver> or hotfix/<semver> (got ${refName})`,
      );
    }
    const short = short7(ctx.sha || "");
    if (!short) {
      throw new Error("release/hotfix publish requires a commit sha");
    }
    // Moving candidate + immutable sha. The final SemVer pin is the git tag only.
    return [`${image}:${version}-candidate`, `${image}:${version}-${short}`];
  }

  const gitTag = gitTagName(ctx);
  if (gitTag !== null) {
    const version = stripLeadingReleaseV(gitTag);
    /** @type {string[]} */
    const tags = [`${image}:${version}`];
    // Clean SemVer vX.Y.Z only → rolling :X.Y / :X.
    // Pre-release (e.g. v1.0.0-beta.2) must NOT get :1.0 / :1 / :latest.
    if (CLEAN_SEMVER_TAG.test(gitTag.startsWith("v") ? gitTag : `v${gitTag}`)) {
      const major = version.split(".")[0];
      const minorMajor = version.split(".").slice(0, 2).join(".");
      tags.push(`${image}:${minorMajor}`, `${image}:${major}`);
    }
    return tags;
  }

  if (eventName === "workflow_dispatch") {
    assertDevChannelPublishRef(ctx);
    const dt = ctx.dispatchTag || "dev";
    // Keep the floating tag `:dev`. A v-prefixed pin (`v9.9.9`) is published as `:9.9.9`.
    const published = dt === "dev" ? "dev" : stripLeadingReleaseV(dt);
    /** @type {string[]} */
    const tags = [`${image}:${published}`];
    const wantLatest =
      ctx.dispatchLatest === true || ctx.dispatchLatest === "true";
    if (wantLatest && dt !== "latest") {
      tags.push(`${image}:latest`);
    }
    return tags;
  }

  throw new Error(`Unsupported event for publish: ${eventName} ref=${ref}`);
}

/**
 * OCI org.opencontainers.image.version.
 * Git tags stay `v…`; the annotation value is SemVer without that prefix
 * (v1.0.0-beta.3 → 1.0.0-beta.3). The floating :dev channel uses 0.0.0-dev.
 * @param {ResolveContext} ctx
 * @returns {string}
 */
export function resolveImageVersion(ctx) {
  if (ctx.eventName === "pull_request") {
    return `pr-${ctx.prNumber}`;
  }
  const gitTag = gitTagName(ctx);
  if (gitTag !== null) return stripLeadingReleaseV(gitTag);
  if (ctx.eventName === "workflow_dispatch") {
    assertDevChannelPublishRef(ctx);
    const dt = ctx.dispatchTag || "dev";
    if (dt === "dev") return DEV_CHANNEL_IMAGE_VERSION;
    return stripLeadingReleaseV(dt);
  }
  if (ctx.eventName === "push" && ctx.ref === "refs/heads/dev") {
    throw new Error(
      "push to dev does not publish images; run workflow_dispatch to build the :dev tag",
    );
  }
  const branchVersion = releaseBranchVersion(ctx.refName || "");
  if (ctx.eventName === "push" && branchVersion) {
    return `${branchVersion}-candidate`;
  }
  throw new Error(
    `cannot resolve OCI image version for event=${ctx.eventName || ""} ref=${ctx.ref || ""}`,
  );
}

/**
 * Assert beta.2 acceptance: only full pre-tag, never rolling / latest.
 * @param {string[]} tags
 * @param {string} image
 */
export function assertBeta2TagSet(tags, image) {
  const expected = [`${image}:1.0.0-beta.2`];
  const sorted = [...tags].sort();
  const expSorted = [...expected].sort();
  if (JSON.stringify(sorted) !== JSON.stringify(expSorted)) {
    throw new Error(
      `v1.0.0-beta.2 must publish only :1.0.0-beta.2 (got ${tags.join(",")})`,
    );
  }
  for (const forbidden of [
    `${image}:latest`,
    `${image}:1`,
    `${image}:1.0`,
    `${image}:1.0.0`,
  ]) {
    if (tags.includes(forbidden)) {
      throw new Error(`forbidden tag for beta.2: ${forbidden}`);
    }
  }
}

/**
 * @param {ResolveContext} ctx
 */
export function resolvePublishImages(ctx) {
  const registry = ctx.registry || "registry.okkey.io";
  const owner = ctx.owner || "okkeyapp";
  const imageApi = `${registry}/${owner}/api`;
  const imageWorker = `${registry}/${owner}/worker`;
  const imageWeb = `${registry}/${owner}/web`;

  let revision = ctx.sha || "";
  if (ctx.eventName === "pull_request") {
    revision = ctx.prHeadSha || revision;
  }

  const tagsApi = tagsForImage(imageApi, ctx);
  const tagsWorker = tagsForImage(imageWorker, ctx);
  const tagsWeb = tagsForImage(imageWeb, ctx);

  if (ctx.refType === "tag" && ctx.refName === "v1.0.0-beta.2") {
    assertBeta2TagSet(tagsApi, imageApi);
    assertBeta2TagSet(tagsWorker, imageWorker);
    assertBeta2TagSet(tagsWeb, imageWeb);
  }

  return {
    revision,
    imageVersion: resolveImageVersion(ctx),
    imageApi,
    imageWorker,
    imageWeb,
    tagsApi,
    tagsWorker,
    tagsWeb,
  };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {ResolveContext}
 */
export function contextFromEnv(env = process.env) {
  return {
    eventName: env.EVENT_NAME || "",
    ref: env.REF || "",
    refType: env.REF_TYPE || "",
    refName: env.REF_NAME || "",
    sha: env.SHA || "",
    prHeadSha: env.PR_HEAD_SHA || "",
    prNumber: env.PR_NUMBER || "",
    dispatchTag: env.DISPATCH_TAG || "",
    dispatchLatest: env.DISPATCH_LATEST || "",
    registry: env.REGISTRY || "registry.okkey.io",
    owner: env.OWNER || "okkeyapp",
  };
}

/**
 * @param {ReturnType<typeof resolvePublishImages>} resolved
 * @param {string} outPath
 */
export function writeGithubOutput(resolved, outPath) {
  const lines = [
    `revision=${resolved.revision}`,
    `image_version=${resolved.imageVersion}`,
    `image_api=${resolved.imageApi}`,
    `image_worker=${resolved.imageWorker}`,
    `image_web=${resolved.imageWeb}`,
    `tags_api=${resolved.tagsApi.join(",")}`,
    `tags_worker=${resolved.tagsWorker.join(",")}`,
    `tags_web=${resolved.tagsWeb.join(",")}`,
  ];
  appendFileSync(outPath, `${lines.join("\n")}\n`, "utf8");
}

function main() {
  const ctx = contextFromEnv();
  const resolved = resolvePublishImages(ctx);
  const outPath = process.env.GITHUB_OUTPUT;
  if (outPath) {
    writeGithubOutput(resolved, outPath);
  }
  process.stdout.write(
    [
      `Revision: ${resolved.revision}`,
      `OCI version: ${resolved.imageVersion}`,
      `api tags: ${resolved.tagsApi.join(",")}`,
      `worker tags: ${resolved.tagsWorker.join(",")}`,
      `web tags: ${resolved.tagsWeb.join(",")}`,
      "",
    ].join("\n"),
  );
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === entry) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
