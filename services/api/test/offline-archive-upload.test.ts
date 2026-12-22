import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

import { HttpApp } from "../src/http.ts";
import { SystemUpdateError } from "../src/system-updates/errors.ts";
import {
  AIRGAP_ARCHIVE_MAX_BYTES_ENV,
  BUNDLE_CORE_PATH,
  BUNDLE_ENTERPRISE_PATH,
  BUNDLE_MANIFEST_PATH,
  OFFLINE_BUNDLE_FORMAT,
  OFFLINE_BUNDLE_FORMAT_VERSION,
  airgapZipLimits,
  buildOfflineBundle,
  verifyOfflineBundle,
  writeZip,
} from "../src/system-updates/offline-bundle.ts";
import {
  generateUpdateKeyPair,
  signOfflinePackage,
  type OfflinePackagePayload,
} from "../src/system-updates/package-format.ts";
import { registerSystemUpdateRoutes } from "../src/system-updates/routes.ts";
import { createSystemUpdateService, type UpdateJob } from "../src/system-updates/service.ts";
import { createUpdateAgent } from "../src/update-agent/server.ts";
import { imageRepository } from "../src/update-agent/apply.ts";
import type { VerifiedImageDigests } from "../src/update-agent/cosign-verify.ts";

const TEST_AIRGAP_MAX = 64_000;

function stubVerifiedDigests(images: Record<string, string>): VerifiedImageDigests {
  const out: VerifiedImageDigests = {};
  let index = 0;
  for (const [key, image] of Object.entries(images)) {
    const hex = (index + 1).toString(16).padStart(2, "0").repeat(32);
    out[key] = `${imageRepository(image)}@sha256:${hex}`;
    index += 1;
  }
  return out;
}

const STUB_BUNDLE_DIGESTS = stubVerifiedDigests({
  api: "ghcr.io/okkeyapp/api:1.2.0",
  web: "ghcr.io/okkeyapp/web:1.2.0",
  worker: "ghcr.io/okkeyapp/worker:1.2.0",
  "enterprise-api": "ghcr.io/example/enterprise-api:2.0.0",
  "enterprise-web": "ghcr.io/example/enterprise-web:2.0.0",
  "enterprise-worker": "ghcr.io/example/enterprise-worker:2.0.0",
});

const corePayload = (): OfflinePackagePayload => ({
  format: "okkey-offline-package",
  formatVersion: 1,
  component: "okkey",
  version: "1.2.0",
  fromVersion: "1.0.0",
  summary: "Core",
  releasedAt: "2026-11-01T00:00:00.000Z",
  imageTag: "1.2.0",
  images: {
    api: "ghcr.io/okkeyapp/api:1.2.0",
    web: "ghcr.io/okkeyapp/web:1.2.0",
    worker: "ghcr.io/okkeyapp/worker:1.2.0",
  },
});

const enterprisePayload = (): OfflinePackagePayload => ({
  format: "okkey-offline-package",
  formatVersion: 1,
  component: "enterprise",
  version: "2.0.0",
  fromVersion: "1.0.0",
  summary: "Enterprise",
  releasedAt: "2026-11-01T00:00:00.000Z",
  imageTag: "2.0.0",
  minCoreVersion: "1.2.0",
  images: {
    "enterprise-api": "ghcr.io/example/enterprise-api:2.0.0",
    "enterprise-web": "ghcr.io/example/enterprise-web:2.0.0",
    "enterprise-worker": "ghcr.io/example/enterprise-worker:2.0.0",
  },
});

function signedBytes(payload: OfflinePackagePayload, privateKeyPem: string): Buffer {
  return Buffer.from(JSON.stringify(signOfflinePackage(payload, privateKeyPem)), "utf8");
}

function withAirgapLimit<T>(maxBytes: number, run: () => Promise<T>): Promise<T> {
  const previous = process.env[AIRGAP_ARCHIVE_MAX_BYTES_ENV];
  process.env[AIRGAP_ARCHIVE_MAX_BYTES_ENV] = String(maxBytes);
  return run().finally(() => {
    if (previous === undefined) {
      delete process.env[AIRGAP_ARCHIVE_MAX_BYTES_ENV];
    } else {
      process.env[AIRGAP_ARCHIVE_MAX_BYTES_ENV] = previous;
    }
  });
}

function recordingEngine(calls: string[]) {
  return {
    async pullImage(image: string) {
      calls.push(`pull:${image}`);
    },
    async imageExists() {
      calls.push("exists");
      return true;
    },
    async findServiceContainer(_project: string, service: string) {
      calls.push(`find:${service}`);
      return { id: service, name: service, service, image: "old" };
    },
    async replaceContainer(container: { service: string }) {
      calls.push(`replace:${container.service}`);
      return {
        async rollback() {
          calls.push(`rollback:${container.service}`);
        },
        async commit() {
          calls.push(`commit:${container.service}`);
        },
      };
    },
  };
}

function tempEnv(contents: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "okkey-archive-upload-"));
  const envFile = path.join(dir, ".env");
  writeFileSync(envFile, contents);
  return envFile;
}

test("POST /system/updates/apply-archive accepts a zip under the air-gap limit", async () => {
  await withAirgapLimit(TEST_AIRGAP_MAX, async () => {
    const coreKeys = generateUpdateKeyPair();
    const enterpriseKeys = generateUpdateKeyPair();
    const zip = buildOfflineBundle(
      signedBytes(corePayload(), coreKeys.privateKeyPem),
      signedBytes(enterprisePayload(), enterpriseKeys.privateKeyPem),
    ).zip;
    assert.ok(zip.length < TEST_AIRGAP_MAX);

    const calls: string[] = [];
    const agent = createUpdateAgent({
      token: "secret",
      publicKeyPem: coreKeys.publicKeyPem,
      enterprisePublicKeyPem: enterpriseKeys.publicKeyPem,
      isolated: false,
      project: "okkey",
      envFilePath: tempEnv("OKKEY_IMAGE_TAG=1.0.0\nOKKEY_ENTERPRISE_IMAGE_TAG=1.0.0\n"),
      engine: recordingEngine(calls),
      verifiedDigests: STUB_BUNDLE_DIGESTS,
    });
    const service = createSystemUpdateService({
      deploymentMode: "self_hosted",
      currentVersion: "1.0.0",
      enterpriseInstalled: true,
      enterpriseVersion: "1.0.0",
      coreFeedUrl: "",
      isolated: true,
      agent: {
        async start() {
          throw new Error("JSON apply should not run");
        },
        async startArchive(archive) {
          const bytes = Buffer.isBuffer(archive) ? archive : Buffer.from("path-not-used");
          const finished = await postZipJob(agent, Buffer.isBuffer(archive) ? archive : bytes);
          return finished.job;
        },
        async get() {
          return null;
        },
      },
      isAdmin: async () => true,
    });
    const app = appWithRoutes(service);
    const response = await dispatchArchive(app, zip);
    assert.equal(response.status, 202);
    const body = response.body as { job?: UpdateJob };
    assert.equal(body.job?.status, "succeeded");
    assert.equal(body.job?.result?.scope, "bundle");
    assert.ok(calls.some((call) => call.startsWith("replace:")));
  });
});

test("POST /system/updates/apply-archive rejects an oversize zip with PACKAGE_TOO_LARGE", async () => {
  await withAirgapLimit(TEST_AIRGAP_MAX, async () => {
    let started = 0;
    const service = createSystemUpdateService({
      deploymentMode: "self_hosted",
      currentVersion: "1.0.0",
      enterpriseInstalled: false,
      enterpriseVersion: "",
      coreFeedUrl: "",
      isolated: true,
      agent: {
        async start() {
          throw new Error("should not run");
        },
        async startArchive() {
          started += 1;
          throw new Error("should not run");
        },
        async get() {
          return null;
        },
      },
      isAdmin: async () => true,
    });
    const app = appWithRoutes(service);
    const oversized = Buffer.alloc(TEST_AIRGAP_MAX + 1, 1);
    oversized[0] = 0x50;
    oversized[1] = 0x4b;
    const response = await dispatchArchive(app, oversized);
    assert.equal(response.status, 400);
    assert.equal((response.body as { error?: string }).error, "PACKAGE_TOO_LARGE");
    assert.match((response.body as { message?: string }).message ?? "", /size limit/i);
    assert.equal(started, 0);
  });
});

test("streaming verify rejects path traversal entries", async () => {
  await withAirgapLimit(TEST_AIRGAP_MAX, async () => {
    const coreKeys = generateUpdateKeyPair();
    const enterpriseKeys = generateUpdateKeyPair();
    const core = signedBytes(corePayload(), coreKeys.privateKeyPem);
    const enterprise = signedBytes(enterprisePayload(), enterpriseKeys.privateKeyPem);
    const zip = writeZip(
      [
        {
          name: BUNDLE_MANIFEST_PATH,
          data: Buffer.from(
            JSON.stringify({
              format: OFFLINE_BUNDLE_FORMAT,
              formatVersion: OFFLINE_BUNDLE_FORMAT_VERSION,
              applyOrder: ["okkey", "enterprise"],
              packages: [
                { component: "okkey", path: BUNDLE_CORE_PATH, sha256: sha256Hex(core) },
                { component: "enterprise", path: BUNDLE_ENTERPRISE_PATH, sha256: sha256Hex(enterprise) },
              ],
            }),
            "utf8",
          ),
        },
        { name: "../evil.txt", data: Buffer.from("nope", "utf8") },
        { name: BUNDLE_CORE_PATH, data: core },
        { name: BUNDLE_ENTERPRISE_PATH, data: enterprise },
      ],
      airgapZipLimits(),
    );

    assert.throws(
      () =>
        verifyOfflineBundle(zip, {
          corePublicKeyPem: coreKeys.publicKeyPem,
          enterprisePublicKeyPem: enterpriseKeys.publicKeyPem,
        }),
      (error: unknown) =>
        error instanceof SystemUpdateError &&
        error.code === "PACKAGE_INVALID" &&
        /path is not allowed/.test(error.message),
    );

    const agent = createUpdateAgent({
      token: "secret",
      publicKeyPem: coreKeys.publicKeyPem,
      enterprisePublicKeyPem: enterpriseKeys.publicKeyPem,
      isolated: false,
      project: "okkey",
      envFilePath: tempEnv("OKKEY_IMAGE_TAG=1.0.0\n"),
      engine: recordingEngine([]),
      verifiedDigests: STUB_BUNDLE_DIGESTS,
    });
    const finished = await postZipJob(agent, zip);
    assert.equal(finished.job.status, "failed");
    assert.equal(finished.job.errorCode, "PACKAGE_INVALID");
    assert.match(finished.job.errorMessage ?? "", /path is not allowed/);
  });
});

test("update agent accepts a raw zip body under the air-gap limit", async () => {
  await withAirgapLimit(TEST_AIRGAP_MAX, async () => {
    const coreKeys = generateUpdateKeyPair();
    const enterpriseKeys = generateUpdateKeyPair();
    const zip = buildOfflineBundle(
      signedBytes(corePayload(), coreKeys.privateKeyPem),
      signedBytes(enterprisePayload(), enterpriseKeys.privateKeyPem),
    ).zip;
    const calls: string[] = [];
    const agent = createUpdateAgent({
      token: "secret",
      publicKeyPem: coreKeys.publicKeyPem,
      enterprisePublicKeyPem: enterpriseKeys.publicKeyPem,
      isolated: false,
      project: "okkey",
      envFilePath: tempEnv("OKKEY_IMAGE_TAG=1.0.0\nOKKEY_ENTERPRISE_IMAGE_TAG=1.0.0\n"),
      engine: recordingEngine(calls),
      verifiedDigests: STUB_BUNDLE_DIGESTS,
    });
    const finished = await postZipJob(agent, zip);
    assert.equal(finished.job.status, "succeeded");
    assert.deepEqual(finished.job.result, {
      scope: "bundle",
      coreVersion: "1.2.0",
      enterpriseVersion: "2.0.0",
    });
  });
});

function appWithRoutes(service: ReturnType<typeof createSystemUpdateService>): HttpApp {
  const app = new HttpApp();
  registerSystemUpdateRoutes(
    (method, routePath, handler) => app.route(method, routePath, handler),
    { deploymentMode: "self_hosted" },
    service,
    async (req) => {
      const header = req.headers["x-user-id"];
      return typeof header === "string" && header.trim() ? header.trim() : null;
    },
  );
  return app;
}

async function dispatchArchive(
  app: HttpApp,
  zip: Buffer,
): Promise<{ status: number; body: unknown }> {
  const req = {
    method: "POST",
    url: "/system/updates/apply-archive",
    headers: {
      "x-user-id": "owner",
      "content-type": "application/zip",
      "content-length": String(zip.length),
    },
    body: zip,
    async *[Symbol.asyncIterator]() {
      yield zip;
    },
  } as unknown as IncomingMessage;
  const res = new MockResponse();
  await app.handler()(req, res as unknown as ServerResponse);
  return { status: res.statusCode, body: JSON.parse(res.body || "{}") };
}

async function postZipJob(
  agent: ReturnType<typeof createUpdateAgent>,
  zip: Buffer,
): Promise<{ job: UpdateJob }> {
  const response = new MockResponse();
  await agent.handler(fakeZipRequest(zip), response as unknown as ServerResponse);
  assert.equal(response.statusCode, 202, response.body);
  const started = JSON.parse(response.body) as { job: UpdateJob };
  await agent.settle();
  const follow = new MockResponse();
  await agent.handler(
    {
      method: "GET",
      url: `/v1/jobs/${started.job.id}`,
      headers: { authorization: "Bearer secret" },
      async *[Symbol.asyncIterator]() {},
    } as unknown as IncomingMessage,
    follow as unknown as ServerResponse,
  );
  assert.equal(follow.statusCode, 200);
  return JSON.parse(follow.body) as { job: UpdateJob };
}

function fakeZipRequest(zip: Buffer): IncomingMessage {
  return {
    method: "POST",
    url: "/v1/jobs",
    headers: {
      authorization: "Bearer secret",
      "content-type": "application/zip",
      "content-length": String(zip.length),
    },
    body: zip,
    async *[Symbol.asyncIterator]() {
      yield zip;
    },
  } as unknown as IncomingMessage;
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

class MockResponse {
  statusCode = 200;
  body = "";
  setHeader(): void {}
  end(chunk?: string): void {
    if (chunk) {
      this.body += chunk;
    }
  }
}
