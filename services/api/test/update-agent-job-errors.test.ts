import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ServerResponse } from "node:http";

import { SystemUpdateError } from "../src/system-updates/errors.ts";
import {
  generateUpdateKeyPair,
  signOfflinePackage,
  type OfflinePackagePayload,
} from "../src/system-updates/package-format.ts";
import {
  containsDockerJobInternals,
  describeDockerPath,
  replaceServiceFailedMessage,
  sanitizeUserFacingJobMessage,
  shortContainerId,
} from "../src/update-agent/job-errors.ts";
import { createUpdateAgentLogger, redactLogFields } from "../src/update-agent/log.ts";
import { createDockerApplyEngine, type DockerTransport } from "../src/update-agent/docker-engine.ts";
import { createUpdateAgent } from "../src/update-agent/server.ts";

const FULL_ID = "a".repeat(64);
const SHORT_ID = FULL_ID.slice(0, 12);

test("shortContainerId keeps the first 12 hex characters", () => {
  assert.equal(shortContainerId(FULL_ID), SHORT_ID);
  assert.equal(shortContainerId(`sha256:${FULL_ID}`), SHORT_ID);
});

test("describeDockerPath extracts operation and short container id", () => {
  const rename = describeDockerPath(
    `/v1.43/containers/${FULL_ID}/rename?name=okkey-worker-1-okkey-prev`,
  );
  assert.equal(rename.operation, "rename");
  assert.equal(rename.shortContainerId, SHORT_ID);
  assert.equal(describeDockerPath("/containers/create?name=okkey-api-1").operation, "create");
});

test("sanitizeUserFacingJobMessage strips Docker paths and full container ids", () => {
  const raw =
    `Docker POST /containers/${FULL_ID}/rename?name=okkey-worker-1-okkey-prev failed. The previous version was restored`;
  const sanitized = sanitizeUserFacingJobMessage(raw);
  assert.equal(sanitized.includes("/containers/"), false);
  assert.equal(/[a-f0-9]{64}/i.test(sanitized), false);
  assert.match(sanitized, /previous version was restored/i);
  assert.equal(containsDockerJobInternals(sanitized), false);
  assert.equal(containsDockerJobInternals(raw), true);
});

test("replaceServiceFailedMessage stays concise for operators UI", () => {
  assert.equal(
    replaceServiceFailedMessage("worker", "restored"),
    "Failed to replace the worker service. The previous version was restored.",
  );
});

test("redactLogFields drops secrets and sensitive keys", () => {
  const secret = "registry-pull-token-9f3c";
  const redacted = redactLogFields(
    {
      image: `ghcr.io/okkeyapp/api:1.2.0 token=${secret}`,
      password: secret,
      headers: { Authorization: `Bearer ${secret}` },
      containerId: SHORT_ID,
    },
    [secret],
  );
  assert.equal(redacted.password, "[redacted]");
  assert.equal(redacted.headers, "[redacted]");
  assert.equal(redacted.containerId, SHORT_ID);
  assert.equal(String(redacted.image).includes(secret), false);
  assert.match(String(redacted.image), /\[redacted\]/);
});

test("docker rename failure job message has no 64-hex id or /containers/ path", async () => {
  const keys = generateUpdateKeyPair();
  const signed = signOfflinePackage(enterprisePayload(), keys.privateKeyPem);
  const envDir = mkdtempSync(path.join(tmpdir(), "okkey-update-"));
  const envFile = path.join(envDir, ".env");
  writeFileSync(envFile, "OKKEY_IMAGE_TAG=1.4.0\nOKKEY_ENTERPRISE_IMAGE_TAG=1.0.0\n");
  const logs: string[] = [];
  const restoreLogs = captureStdout(logs);
  const logger = createUpdateAgentLogger();
  try {
    const transport = dockerRenameFailTransport(FULL_ID);
    const agent = createUpdateAgent({
      token: "secret",
      publicKeyPem: generateUpdateKeyPair().publicKeyPem,
      enterprisePublicKeyPem: keys.publicKeyPem,
      isolated: false,
      project: "okkey",
      envFilePath: envFile,
      engine: createDockerApplyEngine(transport, { logger }),
      verifiedDigests: {
        "enterprise-api": `ghcr.io/example/enterprise-api@sha256:${"11".repeat(32)}`,
        "enterprise-web": `ghcr.io/example/enterprise-web@sha256:${"22".repeat(32)}`,
        "enterprise-worker": `ghcr.io/example/enterprise-worker@sha256:${"33".repeat(32)}`,
      },
      logger,
    });
    const finished = await postJob(agent, signed);
    await agent.settle();
    const message = finished.job.errorMessage ?? "";
    assert.equal(finished.job.status, "failed");
    assert.equal(finished.job.errorCode, "APPLY_FAILED");
    assert.equal(finished.job.errorStage, "replace");
    assert.match(message, /Failed to replace the api service/);
    assert.match(message, /previous version was restored/);
    assert.equal(message.includes("/containers/"), false);
    assert.equal(/[a-f0-9]{64}/i.test(message), false);
    assert.equal(containsDockerJobInternals(message), false);

    const joined = logs.join("\n");
    assert.match(joined, /"stage":"job_start"/);
    assert.match(joined, /"stage":"replace"/);
    assert.match(joined, /"stage":"rollback_start"/);
    assert.match(joined, /"stage":"failure"/);
    assert.match(joined, new RegExp(`"containerId":"${SHORT_ID}"`));
    assert.equal(joined.includes(FULL_ID), false);
  } finally {
    restoreLogs();
  }
});

test("update agent stage logs redact registry credentials", async () => {
  const keys = generateUpdateKeyPair();
  const password = "pull-token-not-a-pat-9f3c";
  const signed = signOfflinePackage(enterprisePayload(), keys.privateKeyPem);
  const envDir = mkdtempSync(path.join(tmpdir(), "okkey-update-"));
  const envFile = path.join(envDir, ".env");
  writeFileSync(envFile, "OKKEY_IMAGE_TAG=1.4.0\nOKKEY_ENTERPRISE_IMAGE_TAG=1.0.0\n");
  const logs: string[] = [];
  const restoreLogs = captureStdout(logs);
  const logger = createUpdateAgentLogger(undefined, [password]);
  try {
    const agent = createUpdateAgent({
      token: "secret",
      publicKeyPem: generateUpdateKeyPair().publicKeyPem,
      enterprisePublicKeyPem: keys.publicKeyPem,
      isolated: false,
      project: "okkey",
      envFilePath: envFile,
      logger,
      engine: {
        async pullImage() {
          throw new SystemUpdateError(
            502,
            "APPLY_FAILED",
            `registry pull failed ${password}`,
            "pull",
          );
        },
        async imageExists() {
          return false;
        },
        async findServiceContainer(_project, service) {
          return { id: service, name: service, service, image: "old" };
        },
        async replaceContainer() {
          throw new Error("should not replace");
        },
        async readRunningCoreVersion() {
          return "1.4.0";
        },
      },
      verifiedDigests: {
        "enterprise-api": `ghcr.io/example/enterprise-api@sha256:${"11".repeat(32)}`,
        "enterprise-web": `ghcr.io/example/enterprise-web@sha256:${"22".repeat(32)}`,
        "enterprise-worker": `ghcr.io/example/enterprise-worker@sha256:${"33".repeat(32)}`,
      },
    });
    const finished = await postJob(agent, {
      ...signed,
      registryCredentials: { server: "ghcr.io", username: "okkey-pull", password },
    });
    await agent.settle();
    assert.equal(finished.job.errorCode, "APPLY_FAILED");
    assert.equal(finished.job.errorStage, "pull");
    assert.match(finished.job.errorMessage ?? "", /\[redacted\]/);
    assert.equal((finished.job.errorMessage ?? "").includes(password), false);
    const joined = logs.join("\n");
    assert.match(joined, /"stage":"job_start"/);
    assert.match(joined, /"stage":"failure"/);
    assert.equal(joined.includes(password), false);
  } finally {
    restoreLogs();
  }
});

function enterprisePayload(): OfflinePackagePayload {
  return {
    format: "okkey-offline-package",
    formatVersion: 1,
    component: "enterprise",
    version: "2.0.0",
    fromVersion: "1.0.0",
    summary: "Enterprise update",
    releasedAt: "2026-01-01T00:00:00.000Z",
    imageTag: "2.0.0",
    minCoreVersion: "1.4.0",
    images: {
      "enterprise-api": "ghcr.io/example/enterprise-api:2.0.0",
      "enterprise-web": "ghcr.io/example/enterprise-web:2.0.0",
      "enterprise-worker": "ghcr.io/example/enterprise-worker:2.0.0",
    },
  };
}

function dockerRenameFailTransport(containerId: string): DockerTransport {
  return async (method, requestPath) => {
    if (requestPath === "/_ping") {
      return {
        status: 200,
        body: "OK",
        headers: { "Api-Version": "1.43", MinAPIVersion: "1.24" },
      };
    }
    if (requestPath.startsWith("/v1.43/images/create")) {
      return { status: 200, body: "" };
    }
    if (requestPath.startsWith("/v1.43/images/") && requestPath.endsWith("/json")) {
      return {
        status: 200,
        body: JSON.stringify({
          Config: {
            Env: ["PATH=/usr/bin", "OKKEY_GIT_SHA=old"],
            WorkingDir: "/app",
            User: "",
            Cmd: ["node", "index.js"],
            Entrypoint: null,
          },
          RepoDigests: [],
        }),
      };
    }
    if (requestPath.includes("/containers/json")) {
      return {
        status: 200,
        body: JSON.stringify([
          {
            Id: containerId,
            Names: ["/okkey-api-1"],
            Image: "ghcr.io/example/enterprise-api:1.0.0",
            Labels: {
              "com.docker.compose.project": "okkey",
              "com.docker.compose.service": "api",
            },
          },
        ]),
      };
    }
    if (requestPath.includes(`/containers/${containerId}/json`)) {
      return {
        status: 200,
        body: JSON.stringify({
          Id: containerId,
          Name: "/okkey-api-1",
          Image: "sha256:old",
          Config: {
            Env: ["PATH=/usr/bin", "OKKEY_VERSION=1.4.0"],
            Hostname: "api",
            Labels: {
              "com.docker.compose.project": "okkey",
              "com.docker.compose.service": "api",
            },
          },
          HostConfig: {},
          NetworkSettings: { Networks: {} },
          State: { Running: true },
        }),
      };
    }
    if (requestPath.includes(`/containers/${containerId}/stop`)) {
      return { status: 204, body: "" };
    }
    if (requestPath.includes(`/containers/${containerId}/rename`)) {
      return { status: 500, body: "rename failed" };
    }
    if (requestPath.includes(`/containers/${containerId}/start`)) {
      return { status: 204, body: "" };
    }
    void method;
    return { status: 204, body: "" };
  };
}

async function postJob(
  agent: ReturnType<typeof createUpdateAgent>,
  body: unknown,
): Promise<{ job: { status: string; errorCode?: string; errorMessage?: string; errorStage?: string } }> {
  const response = new MockResponse();
  await agent.handler(
    {
      method: "POST",
      url: "/v1/jobs",
      headers: { authorization: "Bearer secret" },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify(body));
      },
    } as never,
    response as unknown as ServerResponse,
  );
  assert.equal(response.statusCode, 202);
  const created = JSON.parse(response.body) as { job: { id: string } };
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await agent.settle();
    const poll = new MockResponse();
    await agent.handler(
      {
        method: "GET",
        url: `/v1/jobs/${created.job.id}`,
        headers: { authorization: "Bearer secret" },
        async *[Symbol.asyncIterator]() {},
      } as never,
      poll as unknown as ServerResponse,
    );
    const payload = JSON.parse(poll.body) as {
      job: { status: string; errorCode?: string; errorMessage?: string; errorStage?: string };
    };
    if (payload.job.status === "succeeded" || payload.job.status === "failed") {
      return payload;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("job did not settle");
}

class MockResponse {
  statusCode = 200;
  body = "";
  setHeader(): void {}
  end(chunk?: string): void {
    this.body = chunk ?? "";
  }
}

function captureStdout(logs: string[]): () => void {
  const original = process.stdout.write;
  process.stdout.write = ((
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((err?: Error) => void),
    callback?: (err?: Error) => void,
  ) => {
    logs.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return original.call(process.stdout, chunk, encoding as BufferEncoding, callback);
  }) as typeof process.stdout.write;
  return () => {
    process.stdout.write = original;
  };
}
