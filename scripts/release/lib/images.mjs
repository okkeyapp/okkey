/**
 * Container image evidence for a release candidate.
 * Reuses what publish-images.yml already produces: cosign signature, SBOM,
 * provenance attestations, and OCI labels. Never invents a PASS.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const SERVICES = ["api", "worker", "web"];

export const REQUIRED_OCI_LABELS = [
  "org.opencontainers.image.title",
  "org.opencontainers.image.description",
  "org.opencontainers.image.vendor",
  "org.opencontainers.image.source",
  "org.opencontainers.image.revision",
  "org.opencontainers.image.version",
  "org.opencontainers.image.created",
  "org.opencontainers.image.licenses",
];

/**
 * @returns {{ identityRegexp: string, oidcIssuer: string }}
 */
export function loadCosignIdentityDefaults() {
  const path = join(ROOT, "deploy/docker/cosign-identity.sh");
  const text = readFileSync(path, "utf8");
  const identity =
    text.match(
      /OKKEY_COSIGN_DEFAULT_IDENTITY_REGEXP='([^']+)'/,
    )?.[1] || "";
  const issuer =
    text.match(
      /OKKEY_COSIGN_CERTIFICATE_OIDC_ISSUER_DEFAULT='([^']+)'/,
    )?.[1] || "https://token.actions.githubusercontent.com";
  return { identityRegexp: identity, oidcIssuer: issuer };
}

/**
 * Candidate image tags to probe (final pin first when already published,
 * then release-branch candidate / sha tags from publish-images).
 * @param {{ version: string, sha: string, includeFinalPin?: boolean }} args
 * @returns {string[]}
 */
export function candidateImageTags(args) {
  const version = String(args.version || "").replace(/^v/, "");
  const sha7 = String(args.sha || "").slice(0, 7);
  const tags = [];
  if (version) {
    if (args.includeFinalPin !== false) tags.push(version);
    tags.push(`${version}-candidate`);
    if (sha7) tags.push(`${version}-${sha7}`);
  }
  return [...new Set(tags)];
}

/**
 * @param {string} cmd
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 */
function runCapture(cmd, argv, opts = {}) {
  const res = spawnSync(cmd, argv, {
    encoding: "utf8",
    env: opts.env || process.env,
  });
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? String(res.error.message || res.error) : null,
  };
}

/**
 * @param {string} binary
 */
export function hasBinary(binary) {
  const res = spawnSync(binary, ["version"], { encoding: "utf8" });
  if (res.error && res.error.code === "ENOENT") return false;
  // cosign prints a banner even when "version" is wrong; existence is enough
  return res.error?.code !== "ENOENT";
}

/**
 * Resolve a digest for image:tag via crane or docker buildx.
 * @param {string} imageRef
 * @returns {{ digest: string | null, detail: string }}
 */
export function resolveImageDigest(imageRef) {
  if (hasBinary("crane")) {
    const r = runCapture("crane", ["digest", imageRef]);
    if (r.ok) {
      const digest = r.stdout.trim();
      if (digest.startsWith("sha256:")) return { digest, detail: "crane digest" };
    }
  }
  const docker = runCapture("docker", [
    "buildx",
    "imagetools",
    "inspect",
    "--format",
    "{{.Manifest.Digest}}",
    imageRef,
  ]);
  if (docker.ok) {
    const digest = docker.stdout.trim();
    if (digest.startsWith("sha256:")) {
      return { digest, detail: "docker buildx imagetools" };
    }
  }
  return {
    digest: null,
    detail: `Could not resolve digest for ${imageRef}`,
  };
}

/**
 * Read OCI config labels via crane/docker.
 * @param {string} imageRef
 * @returns {{ labels: Record<string, string>, detail: string }}
 */
export function readOciLabels(imageRef) {
  if (hasBinary("crane")) {
    const r = runCapture("crane", ["config", imageRef]);
    if (r.ok) {
      try {
        const cfg = JSON.parse(r.stdout);
        const labels = cfg?.config?.Labels || cfg?.config?.labels || {};
        return { labels: labels || {}, detail: "crane config" };
      } catch (error) {
        return {
          labels: {},
          detail: `crane config parse failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
  }
  const docker = runCapture("docker", [
    "buildx",
    "imagetools",
    "inspect",
    "--raw",
    imageRef,
  ]);
  if (docker.ok) {
    return {
      labels: {},
      detail:
        "docker imagetools --raw available but index has no config labels; prefer crane for label checks",
    };
  }
  return { labels: {}, detail: "no crane/docker available to read OCI labels" };
}

/**
 * @param {string} digestRef image@sha256:…
 * @param {{ identityRegexp: string, oidcIssuer: string }} identity
 */
export function verifyCosignSignature(digestRef, identity) {
  if (!hasBinary("cosign")) {
    return { ok: false, missingTool: true, detail: "cosign binary not found" };
  }
  const r = runCapture("cosign", [
    "verify",
    "--certificate-identity-regexp",
    identity.identityRegexp,
    "--certificate-oidc-issuer",
    identity.oidcIssuer,
    digestRef,
  ]);
  return {
    ok: r.ok,
    missingTool: false,
    detail: r.ok
      ? "cosign verify OK"
      : `cosign verify failed: ${(r.stderr || r.stdout || r.error || "").trim().slice(0, 400)}`,
  };
}

/**
 * BuildKit (docker buildx) attaches SBOM + provenance as attestation manifests
 * inside the OCI index (not cosign attestations). Detect them via crane/docker.
 * @param {string} digestRef image@sha256:…
 * @returns {{ sbom: boolean, provenance: boolean, detail: string, missingTool: boolean }}
 */
export function readBuildkitAttestations(digestRef) {
  let raw = "";
  if (hasBinary("crane")) {
    const r = runCapture("crane", ["manifest", digestRef]);
    if (!r.ok) {
      return {
        sbom: false,
        provenance: false,
        missingTool: false,
        detail: `crane manifest failed: ${(r.stderr || r.error || "").trim().slice(0, 200)}`,
      };
    }
    raw = r.stdout;
  } else {
    const docker = runCapture("docker", [
      "buildx",
      "imagetools",
      "inspect",
      "--raw",
      digestRef,
    ]);
    if (!docker.ok) {
      return {
        sbom: false,
        provenance: false,
        missingTool: true,
        detail: "crane/docker unavailable to read OCI attestations",
      };
    }
    raw = docker.stdout;
  }

  let index;
  try {
    index = JSON.parse(raw);
  } catch (error) {
    return {
      sbom: false,
      provenance: false,
      missingTool: false,
      detail: `manifest JSON parse failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const attestationDigests = [];
  for (const entry of index.manifests || []) {
    const ann = entry.annotations || {};
    if (ann["vnd.docker.reference.type"] === "attestation-manifest" && entry.digest) {
      attestationDigests.push(entry.digest);
    }
  }
  if (attestationDigests.length === 0) {
    return {
      sbom: false,
      provenance: false,
      missingTool: false,
      detail: "OCI index has no BuildKit attestation-manifest descriptors",
    };
  }

  const image = digestRef.split("@")[0];
  let sbom = false;
  let provenance = false;
  for (const dig of attestationDigests) {
    const childRef = `${image}@${dig}`;
    const child = hasBinary("crane")
      ? runCapture("crane", ["manifest", childRef])
      : runCapture("docker", ["buildx", "imagetools", "inspect", "--raw", childRef]);
    if (!child.ok) continue;
    let manifest;
    try {
      manifest = JSON.parse(child.stdout);
    } catch {
      continue;
    }
    for (const layer of manifest.layers || []) {
      const predicate =
        (layer.annotations || {})["in-toto.io/predicate-type"] || "";
      if (predicate.includes("spdx.dev/Document")) sbom = true;
      if (predicate.includes("slsa.dev/provenance")) provenance = true;
    }
  }

  return {
    sbom,
    provenance,
    missingTool: false,
    detail: `BuildKit attestations: sbom=${sbom} provenance=${provenance} (${attestationDigests.length} attestation manifest(s))`,
  };
}

/**
 * Check signature, SBOM, provenance, and OCI labels for one service image tag.
 * @param {{ service: string, tag: string, registry?: string, owner?: string }} args
 */
export function inspectCandidateImage(args) {
  const registry = args.registry || "ghcr.io";
  const owner = args.owner || "okkeyapp";
  const image = `${registry}/${owner}/${args.service}`;
  const imageRef = `${image}:${args.tag}`;
  const packageUrl = `https://github.com/orgs/${owner}/packages/container/package/${args.service}`;
  const identity = loadCosignIdentityDefaults();

  const resolved = resolveImageDigest(imageRef);
  if (!resolved.digest) {
    return {
      service: args.service,
      tag: args.tag,
      imageRef,
      digest: null,
      link: packageUrl,
      status: /** @type {const} */ ("FAIL"),
      detail: resolved.detail,
      signature: false,
      sbom: false,
      provenance: false,
      labelsOk: false,
      missingLabels: REQUIRED_OCI_LABELS.slice(),
    };
  }

  const digestRef = `${image}@${resolved.digest}`;
  const sig = verifyCosignSignature(digestRef, identity);
  const attest = readBuildkitAttestations(digestRef);
  const sbom = attest.sbom;
  const provenance = attest.provenance;

  const labelInfo = readOciLabels(digestRef);
  const missingLabels = REQUIRED_OCI_LABELS.filter((k) => !labelInfo.labels?.[k]);
  // When crane cannot read labels but signature exists, treat labels as unknown
  // rather than inventing PASS.
  const labelsReadable = Object.keys(labelInfo.labels || {}).length > 0;
  const labelsOk = labelsReadable && missingLabels.length === 0;

  const toolsMissing = sig.missingTool === true;
  let status;
  let detailParts = [
    `digest ${resolved.digest}`,
    sig.ok ? "signature PASS" : "signature FAIL",
    sbom ? "SBOM PASS" : "SBOM FAIL",
    provenance ? "provenance PASS" : "provenance FAIL",
    labelsOk
      ? "OCI labels PASS"
      : labelsReadable
        ? `OCI labels FAIL (missing: ${missingLabels.join(", ")})`
        : `OCI labels no data yet (${labelInfo.detail})`,
  ];

  if (toolsMissing) {
    status = "no data yet";
    detailParts = [`digest ${resolved.digest}`, "cosign not available in this environment"];
  } else if (sig.ok && sbom && provenance && (labelsOk || !labelsReadable)) {
    // Labels unreadable with tools still count as incomplete evidence.
    status = labelsOk ? "PASS" : "no data yet";
  } else if (!sig.ok || !sbom || !provenance || (labelsReadable && !labelsOk)) {
    status = "FAIL";
  } else {
    status = "no data yet";
  }

  return {
    service: args.service,
    tag: args.tag,
    imageRef,
    digest: resolved.digest,
    link: packageUrl,
    status,
    detail: detailParts.join("; "),
    signature: sig.ok,
    sbom,
    provenance,
    labelsOk,
    missingLabels: labelsReadable ? missingLabels : REQUIRED_OCI_LABELS.slice(),
  };
}

/**
 * Pick the first tag that resolves for each service and inspect it.
 * @param {{ version: string, sha: string, tags?: string[] }} args
 */
export function inspectCandidateImages(args) {
  const tags = args.tags || candidateImageTags(args);
  /** @type {ReturnType<typeof inspectCandidateImage>[]} */
  const results = [];
  for (const service of SERVICES) {
    let chosen = null;
    for (const tag of tags) {
      const imageRef = `ghcr.io/okkeyapp/${service}:${tag}`;
      const resolved = resolveImageDigest(imageRef);
      if (resolved.digest) {
        chosen = inspectCandidateImage({ service, tag });
        break;
      }
    }
    if (!chosen) {
      results.push({
        service,
        tag: tags[0] || args.version,
        imageRef: `ghcr.io/okkeyapp/${service}:${tags[0] || args.version}`,
        digest: null,
        link: `https://github.com/orgs/okkeyapp/packages/container/package/${service}`,
        status: "FAIL",
        detail: `No candidate image found for tags: ${tags.join(", ")}`,
        signature: false,
        sbom: false,
        provenance: false,
        labelsOk: false,
        missingLabels: REQUIRED_OCI_LABELS.slice(),
      });
    } else {
      results.push(chosen);
    }
  }
  return results;
}

export { SERVICES as IMAGE_SERVICES };
