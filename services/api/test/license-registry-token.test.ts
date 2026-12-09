import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { isSystemUpdateError } from "../src/system-updates/errors.ts";
import { parseUpdateFeed } from "../src/system-updates/package-format.ts";
import {
  clearLicenseRegistryTokenCache,
  resolveEnterprisePullCredentials,
} from "../src/update-agent/license-registry-token.ts";
import { classifyImagePullFailure } from "../src/update-agent/docker-engine.ts";

const LICENSE_KEY = "license-key-core-486";
const PULL_TOKEN = "short-lived-core-registry-token-486";

async function startTokenServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    req.resume();
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/v1/enterprise-updates/registry-token`,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

test("parseUpdateFeed accepts non-secret registryCredentials hint", () => {
  const feed = parseUpdateFeed({
    schema: "okkey.update-feed.v1",
    packages: [
      {
        component: "enterprise",
        version: "1.2.0",
        fromVersion: "1.1.0",
        summary: "enterprise",
        releasedAt: "2026-11-14T00:00:00.000Z",
        packageUrl: "https://license.okkey.io/v1/enterprise-updates/packages/okkey-enterprise-1.2.0.okpkg",
        packageSha256: "a".repeat(64),
        minCoreVersion: "1.2.0",
      },
    ],
    registryCredentials: {
      registry: "license.okkey.io",
      tokenUrl: "https://license.okkey.io/v1/enterprise-updates/registry-token",
    },
  });
  assert.equal(feed.registryCredentials, undefined);
  assert.deepEqual(feed.registryAccess, {
    registry: "license.okkey.io",
    tokenUrl: "https://license.okkey.io/v1/enterprise-updates/registry-token",
  });
});

test("resolveEnterprisePullCredentials exchanges license key for X-Registry-Auth material", async () => {
  clearLicenseRegistryTokenCache();
  const server = await startTokenServer((req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.headers["x-okkey-license-key"], LICENSE_KEY);
    const body = Buffer.from(
      JSON.stringify({
        token: PULL_TOKEN,
        username: "okkey",
        expiresIn: 300,
        registry: "license.okkey.io",
        scopes: [
          "repository:okkey-enterprise/api:pull",
          "repository:okkey-enterprise/web:pull",
          "repository:okkey-enterprise/worker:pull",
        ],
      }),
      "utf8",
    );
    res.writeHead(200, {
      "content-type": "application/json",
      "content-length": body.byteLength,
    });
    res.end(body);
  });
  try {
    const credentials = await resolveEnterprisePullCredentials({
      access: {
        registry: "license.okkey.io",
        tokenUrl: server.url,
      },
      licenseKey: LICENSE_KEY,
    });
    assert.deepEqual(credentials, {
      server: "license.okkey.io",
      username: "okkey",
      password: PULL_TOKEN,
    });
  } finally {
    clearLicenseRegistryTokenCache();
    await server.close();
  }
});

test("401 from registry-token becomes REGISTRY_LICENSE_REJECTED", async () => {
  clearLicenseRegistryTokenCache();
  const server = await startTokenServer((_req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "LICENSE_REQUIRED" }));
  });
  try {
    await assert.rejects(
      () =>
        resolveEnterprisePullCredentials({
          access: { registry: "license.okkey.io", tokenUrl: server.url },
          licenseKey: LICENSE_KEY,
        }),
      (error: unknown) =>
        isSystemUpdateError(error) &&
        error.code === "REGISTRY_LICENSE_REJECTED" &&
        error.statusCode === 401,
    );
  } finally {
    clearLicenseRegistryTokenCache();
    await server.close();
  }
});

test("classifyImagePullFailure maps denied and unavailable responses", () => {
  const denied = classifyImagePullFailure(
    "license.okkey.io/okkey-enterprise/api:1.0.0",
    401,
    '{"error":"denied: requested access to the resource is denied"}',
  );
  assert.equal(denied.code, "REGISTRY_PULL_DENIED");
  assert.equal(denied.statusCode, 401);

  const unavailable = classifyImagePullFailure(
    "license.okkey.io/okkey-enterprise/api:1.0.0",
    503,
    "service unavailable",
  );
  assert.equal(unavailable.code, "REGISTRY_PULL_UNAVAILABLE");
  assert.equal(unavailable.statusCode, 503);
});
