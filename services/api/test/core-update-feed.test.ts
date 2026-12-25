import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../src/config.ts";
import {
  buildCoreReleasePackage,
  buildCoreReleasePackageFromBaseUrl,
  CORE_RELEASE_IMAGE_REGISTRY,
  coreReleasePublishFlags,
  normalizeCoreReleaseImageRegistry,
  readCoreReleaseSigningKey,
  resolveCoreReleaseImageRegistry,
  resolveCoreReleasePackageUrl,
  writeCoreReleaseFiles,
} from "../src/system-updates/build-core-release-package.ts";
import {
  DEFAULT_CORE_UPDATE_FEED_URL,
  resolveCoreUpdateFeedUrl,
} from "../src/system-updates/core-feed.ts";
import { downloadSignedPackage, fetchUpdateFeed } from "../src/system-updates/feed.ts";
import { SystemUpdateError } from "../src/system-updates/errors.ts";
import {
  generateUpdateKeyPair,
  normalizePublicKey,
  parseUpdateFeed,
  verifyOfflinePackage,
} from "../src/system-updates/package-format.ts";
import { createSystemUpdateService } from "../src/system-updates/service.ts";
import {
  DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY,
  resolveTrustedCorePublicKey,
} from "../src/system-updates/trusted-key.ts";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const builderPath = fileURLToPath(
  new URL("../src/system-updates/build-core-release-package.ts", import.meta.url),
);
const fixturePath = path.join(repoRoot, "deploy/docker/fixtures/update-feed.v1.json");

function withEnv(vars: Record<string, string | undefined>, run: () => void): void {
  const snapshot = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    snapshot.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    run();
  } finally {
    for (const [key, value] of snapshot.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function builderChildEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.OKKEY_CORE_PACKAGE_BASE_URL;
  delete env.OKKEY_CORE_IMAGE_REGISTRY;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

function runCoreReleaseCli(
  args: string[],
  extraEnv: Record<string, string | undefined> = {},
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ["--experimental-strip-types", builderPath, ...args], {
    env: builderChildEnv(extraEnv),
    encoding: "utf8",
  });
}

function configEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    NODE_ENV: "test",
    DEPLOY_ENV: "dev",
    OKKEY_SALES_EMAIL: process.env.OKKEY_SALES_EMAIL || "sales@okkey.test",
    OKKEY_UPDATE_CORE_FEED_URL: "",
    OKKEY_UPDATE_FEED_URL: "",
    OKKEY_UPDATE_ISOLATED: "false",
    ...extra,
  };
}

test("core feed URL resolution uses the GitHub Releases default, then env overrides", () => {
  assert.equal(resolveCoreUpdateFeedUrl(undefined, undefined), DEFAULT_CORE_UPDATE_FEED_URL);
  assert.equal(resolveCoreUpdateFeedUrl("", "  "), DEFAULT_CORE_UPDATE_FEED_URL);
  assert.equal(
    resolveCoreUpdateFeedUrl(" https://updates.example/core.json ", ""),
    "https://updates.example/core.json",
  );
  assert.equal(
    resolveCoreUpdateFeedUrl("", "https://legacy.example/feed.json"),
    "https://legacy.example/feed.json",
  );
  assert.equal(
    resolveCoreUpdateFeedUrl("https://core.example/feed.json", "https://legacy.example/feed.json"),
    "https://core.example/feed.json",
  );
  assert.equal(
    DEFAULT_CORE_UPDATE_FEED_URL,
    "https://github.com/okkeyapp/okkey/releases/latest/download/feed.json",
  );
});

test("loadConfig resolves default, override, legacy alias, and isolated mode", () => {
  withEnv(configEnv({ OKKEY_UPDATE_TRUSTED_PUBLIC_KEY: "" }), () => {
    const cfg = loadConfig();
    assert.equal(cfg.updateCoreFeedUrl, DEFAULT_CORE_UPDATE_FEED_URL);
    assert.equal(cfg.updateIsolated, false);
    assert.equal(
      cfg.updateTrustedPublicKey,
      normalizePublicKey(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY),
    );
    assert.equal(cfg.updateTrustedPublicKey, resolveTrustedCorePublicKey(""));
  });
  const overrideKey = generateUpdateKeyPair().publicKeyPem;
  withEnv(configEnv({ OKKEY_UPDATE_TRUSTED_PUBLIC_KEY: overrideKey }), () => {
    assert.equal(loadConfig().updateTrustedPublicKey, normalizePublicKey(overrideKey));
  });
  withEnv(configEnv({ OKKEY_UPDATE_CORE_FEED_URL: "https://core.example/feed.json" }), () => {
    assert.equal(loadConfig().updateCoreFeedUrl, "https://core.example/feed.json");
  });
  withEnv(
    configEnv({
      OKKEY_UPDATE_CORE_FEED_URL: "",
      OKKEY_UPDATE_FEED_URL: "https://legacy.example/feed.json",
    }),
    () => {
      assert.equal(loadConfig().updateCoreFeedUrl, "https://legacy.example/feed.json");
    },
  );
  withEnv(configEnv({ OKKEY_UPDATE_ISOLATED: "true" }), () => {
    const cfg = loadConfig();
    assert.equal(cfg.updateIsolated, true);
    assert.equal(cfg.updateCoreFeedUrl, DEFAULT_CORE_UPDATE_FEED_URL);
  });
});

test("a clean install sees a newer version from the feed fixture", async () => {
  let feedUrl = "";
  let isolated = true;
  withEnv(configEnv(), () => {
    const cfg = loadConfig();
    feedUrl = cfg.updateCoreFeedUrl;
    isolated = cfg.updateIsolated;
  });
  assert.equal(feedUrl, DEFAULT_CORE_UPDATE_FEED_URL);
  assert.equal(isolated, false);
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as { packages: Array<{ version: string }> };
  const seen: string[] = [];
  const service = createSystemUpdateService({
    deploymentMode: "self_hosted",
    currentVersion: "1.0.0-beta.2",
    enterpriseInstalled: false,
    enterpriseVersion: "",
    coreFeedUrl: feedUrl,
    isolated,
    fetchImpl: async (url) => {
      seen.push(url);
      return new Response(JSON.stringify(fixture), { status: 200, headers: { "content-type": "application/json" } });
    },
    agent: {
      async start() {
        throw new Error("apply");
      },
      async get() {
        return null;
      },
    },
    isAdmin: async () => true,
  });
  const status = await service.statusFor("owner");
  assert.deepEqual(seen, [DEFAULT_CORE_UPDATE_FEED_URL]);
  assert.equal(status.feedConfigured, true);
  assert.equal(status.isolated, false);
  assert.equal(status.updates.length, 1);
  assert.equal(status.updates[0]?.component, "okkey");
  assert.equal(status.updates[0]?.fromVersion, "1.0.0-beta.2");
  assert.equal(status.updates[0]?.toVersion, fixture.packages[0]?.version);
  assert.equal(status.updates[0]?.toVersion, "1.1.0");
});

test("isolated mode does not fetch the default core feed", async () => {
  let called = false;
  const service = createSystemUpdateService({
    deploymentMode: "self_hosted",
    currentVersion: "1.0.0-beta.2",
    enterpriseInstalled: false,
    enterpriseVersion: "",
    coreFeedUrl: DEFAULT_CORE_UPDATE_FEED_URL,
    isolated: true,
    fetchImpl: async () => {
      called = true;
      throw new Error("should not fetch");
    },
    agent: {
      async start() {
        throw new Error("apply");
      },
      async get() {
        return null;
      },
    },
    isAdmin: async () => true,
  });
  const status = await service.statusFor("owner");
  assert.equal(called, false);
  assert.equal(status.updates.length, 0);
  assert.equal(status.isolated, true);
  await assert.rejects(
    () => service.apply("owner", { source: "feed", component: "okkey" }),
    (error: unknown) => {
      assert.ok(error instanceof SystemUpdateError);
      assert.equal(error.code, "FEED_UNAVAILABLE");
      return true;
    },
  );
  assert.equal(called, false);
});

test("GitHub release redirects are followed and other cross-host redirects are refused", async () => {
  const feed = {
    schema: "okkey.update-feed.v1",
    packages: [
      {
        component: "okkey",
        version: "1.1.0",
        fromVersion: "0.0.0",
        summary: "Core",
        releasedAt: "2026-11-01T00:00:00.000Z",
        packageUrl: "https://github.com/okkeyapp/okkey/releases/download/v1.1.0/okkey-1.1.0.okpkg",
        packageSha256: "ab".repeat(32),
      },
    ],
  };
  const seen: string[] = [];
  const document = await fetchUpdateFeed(DEFAULT_CORE_UPDATE_FEED_URL, false, async (url) => {
    seen.push(url);
    if (url.includes("/releases/latest/")) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://github.com/okkeyapp/okkey/releases/download/v1.1.0/feed.json" },
      });
    }
    if (url.includes("/releases/download/")) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://release-assets.githubusercontent.com/feed?sig=1" },
      });
    }
    return new Response(JSON.stringify(feed), { status: 200 });
  });
  assert.equal(document?.packages[0]?.version, "1.1.0");
  assert.equal(seen.length, 3);
  assert.equal(seen[2], "https://release-assets.githubusercontent.com/feed?sig=1");

  const blocked: string[] = [];
  await assert.rejects(
    () =>
      fetchUpdateFeed("https://updates.example/feed.json", false, async (url) => {
        blocked.push(url);
        return new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/secret" },
        });
      }),
    (error: unknown) => {
      assert.ok(error instanceof SystemUpdateError);
      assert.equal(error.code, "FEED_REDIRECT_FORBIDDEN");
      return true;
    },
  );
  assert.deepEqual(blocked, ["https://updates.example/feed.json"]);

  await assert.rejects(
    () =>
      fetchUpdateFeed("https://updates.example/feed.json", false, async () => {
        return new Response(null, {
          status: 302,
          headers: { location: "http://updates.example/feed.json" },
        });
      }),
    (error: unknown) => {
      assert.ok(error instanceof SystemUpdateError);
      assert.equal(error.code, "FEED_REDIRECT_FORBIDDEN");
      return true;
    },
  );
});

test("core release package matches the offline format and is verified with the existing checker", () => {
  const keys = generateUpdateKeyPair();
  const packageUrl =
    "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg";
  const built = buildCoreReleasePackage({
    version: "v1.2.3",
    packageUrl,
    privateKeyPem: keys.privateKeyPem.replace(/\n/g, "\\n"),
    releasedAt: "2026-11-14T00:00:00.000Z",
    currentLatestVersion: "v1.2.2",
  });
  assert.equal(built.version, "1.2.3");
  assert.equal(built.fileName, "okkey-1.2.3.okpkg");
  assert.equal(built.flags.prerelease, false);
  assert.equal(built.flags.latest, true);
  const verified = verifyOfflinePackage(JSON.parse(built.packageBytes.toString("utf8")), keys.publicKeyPem);
  assert.equal(verified.payload.component, "okkey");
  assert.equal(verified.payload.version, "1.2.3");
  assert.equal(verified.payload.imageTag, "1.2.3");
  assert.equal(verified.payload.images.api, "ghcr.io/okkeyapp/api:1.2.3");
  assert.equal(verified.payload.images.web, "ghcr.io/okkeyapp/web:1.2.3");
  assert.equal(verified.payload.images.worker, "ghcr.io/okkeyapp/worker:1.2.3");
  const feed = parseUpdateFeed(built.feed);
  assert.equal(feed.packages.length, 1);
  assert.equal(feed.packages[0]?.packageUrl, packageUrl);
  assert.equal(feed.packages[0]?.packageSha256, built.packageSha256);
  assert.equal(feed.packages[0]?.component, "okkey");
  const tampered = JSON.parse(built.packageBytes.toString("utf8")) as { payload: { version: string } };
  tampered.payload.version = "9.9.9";
  assert.throws(() => verifyOfflinePackage(tampered, keys.publicKeyPem), (error: unknown) => {
    assert.ok(error instanceof SystemUpdateError);
    assert.equal(error.code, "SIGNATURE_INVALID");
    return true;
  });
});

test("beta tags are not GitHub pre-releases and latest follows SemVer", () => {
  assert.deepEqual(coreReleasePublishFlags("1.0.0-beta.3", null), { prerelease: false, latest: true });
  assert.deepEqual(coreReleasePublishFlags("1.0.0-beta.3", "v1.0.0-beta.2"), {
    prerelease: false,
    latest: true,
  });
  assert.deepEqual(coreReleasePublishFlags("1.0.0-beta.2", "1.0.0"), {
    prerelease: false,
    latest: false,
  });
  assert.deepEqual(coreReleasePublishFlags("1.0.0", "1.0.0-beta.4"), {
    prerelease: false,
    latest: true,
  });
  assert.deepEqual(coreReleasePublishFlags("1.0.1-beta.1", "1.0.0"), {
    prerelease: false,
    latest: true,
  });
  assert.equal(coreReleasePublishFlags("1.2.3", "1.2.3").latest, true);
  assert.match(buildCoreReleasePackage({
    version: "1.0.0-beta.3",
    packageUrl: "https://github.com/okkeyapp/okkey/releases/download/v1.0.0-beta.3/okkey-1.0.0-beta.3.okpkg",
    privateKeyPem: generateUpdateKeyPair().privateKeyPem,
    releasedAt: "2026-11-14T00:00:00.000Z",
  }).notes, /not marked as a pre-release/);
});

test("the release CLI signs with the env key and does not print it", () => {
  const keys = generateUpdateKeyPair();
  const dir = mkdtempSync(path.join(tmpdir(), "okkey-core-feed-"));
  try {
    const result = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        builderPath,
        "--version",
        "1.2.3",
        "--package-url",
        "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg",
        "--out",
        dir,
        "--released-at",
        "2026-11-14T00:00:00.000Z",
        "--current-latest",
        "1.2.0",
        "--repository",
        "okkeyapp/okkey",
      ],
      {
        env: builderChildEnv({
          OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem,
        }),
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.includes("PRIVATE KEY"), false);
    assert.equal(result.stderr.includes("PRIVATE KEY"), false);
    const feed = parseUpdateFeed(JSON.parse(readFileSync(path.join(dir, "feed.json"), "utf8")));
    const bytes = readFileSync(path.join(dir, "okkey-1.2.3.okpkg"));
    assert.equal(feed.packages[0]?.packageSha256, createHash("sha256").update(bytes).digest("hex"));
    const verified = verifyOfflinePackage(JSON.parse(bytes.toString("utf8")), keys.publicKeyPem);
    assert.equal(verified.payload.version, "1.2.3");
    assert.equal(readFileSync(path.join(dir, "release-flags"), "utf8"), "latest=true\nprerelease=false\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const missing = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      builderPath,
      "--version",
      "1.2.3",
      "--package-url",
      "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg",
      "--out",
      dir,
    ],
    {
      env: builderChildEnv({ OKKEY_CORE_RELEASE_SIGNING_KEY: "" }),
      encoding: "utf8",
    },
  );
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /OKKEY_CORE_RELEASE_SIGNING_KEY/);
  assert.throws(() => readCoreReleaseSigningKey({ OKKEY_CORE_RELEASE_SIGNING_KEY: "" }));
});

test("downloaded package bytes must match the feed checksum after a same-host redirect", async () => {
  const keys = generateUpdateKeyPair();
  const packageUrl = "https://updates.example/okkey-1.2.3.okpkg";
  const built = buildCoreReleasePackage({
    version: "1.2.3",
    packageUrl: "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg",
    privateKeyPem: keys.privateKeyPem,
    releasedAt: "2026-11-14T00:00:00.000Z",
  });
  const dir = mkdtempSync(path.join(tmpdir(), "okkey-core-feed-files-"));
  try {
    writeCoreReleaseFiles(dir, built);
    assert.equal(readFileSync(path.join(dir, "feed.json"), "utf8").includes(built.packageSha256), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const downloaded = await downloadSignedPackage(packageUrl, built.packageSha256, async (url) => {
    if (url === packageUrl) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://updates.example/objects/okkey-1.2.3.okpkg" },
      });
    }
    return new Response(built.packageBytes, { status: 200 });
  });
  assert.equal(downloaded.payload.version, "1.2.3");
});

function assertVerifiedCoreImages(
  packageBytes: Buffer | string,
  publicKeyPem: string,
  version: string,
  registry: string,
): void {
  const verified = verifyOfflinePackage(JSON.parse(packageBytes.toString()), publicKeyPem);
  assert.equal(verified.payload.version, version);
  assert.equal(verified.payload.images.api, `${registry}/api:${version}`);
  assert.equal(verified.payload.images.web, `${registry}/web:${version}`);
  assert.equal(verified.payload.images.worker, `${registry}/worker:${version}`);
}

test("legacy --package-url still builds default ghcr images and rejects URLs without /releases/download/", () => {
  const keys = generateUpdateKeyPair();
  const packageUrl =
    "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg";
  const built = buildCoreReleasePackage({
    version: "1.2.3",
    packageUrl,
    privateKeyPem: keys.privateKeyPem,
    releasedAt: "2026-11-14T00:00:00.000Z",
  });
  assert.equal(built.feed.packages[0]?.packageUrl, packageUrl);
  assertVerifiedCoreImages(built.packageBytes, keys.publicKeyPem, "1.2.3", CORE_RELEASE_IMAGE_REGISTRY);
  assert.equal(
    resolveCoreReleasePackageUrl({ version: "1.2.3", packageUrl }),
    packageUrl,
  );
  assert.throws(
    () =>
      buildCoreReleasePackage({
        version: "1.2.3",
        packageUrl: "https://updates.example.com/okkey-1.2.3.okpkg",
        privateKeyPem: keys.privateKeyPem,
      }),
    /package URL must be the GitHub Release asset URL/,
  );

  const dir = mkdtempSync(path.join(tmpdir(), "okkey-core-feed-legacy-"));
  try {
    const ok = runCoreReleaseCli(
      [
        "--version",
        "1.2.3",
        "--package-url",
        packageUrl,
        "--out",
        dir,
        "--released-at",
        "2026-11-14T00:00:00.000Z",
      ],
      { OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem },
    );
    assert.equal(ok.status, 0, ok.stderr);
    const feed = parseUpdateFeed(JSON.parse(readFileSync(path.join(dir, "feed.json"), "utf8")));
    assert.equal(feed.packages[0]?.packageUrl, packageUrl);
    assertVerifiedCoreImages(
      readFileSync(path.join(dir, "okkey-1.2.3.okpkg")),
      keys.publicKeyPem,
      "1.2.3",
      "ghcr.io/okkeyapp",
    );

    const rejected = runCoreReleaseCli(
      [
        "--version",
        "1.2.3",
        "--package-url",
        "https://updates.example.com/okkey/1.2.3/okkey-1.2.3.okpkg",
        "--out",
        dir,
      ],
      { OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem },
    );
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /package URL must be the GitHub Release asset URL/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("package base URL appends the versioned package file name and strips trailing slashes", () => {
  const keys = generateUpdateKeyPair();
  const expected = "https://updates.example.com/okkey/1.2.3/okkey-1.2.3.okpkg";
  for (const base of [
    "https://updates.example.com/okkey/1.2.3",
    "https://updates.example.com/okkey/1.2.3/",
    "https://updates.example.com/okkey/1.2.3///",
    "  https://updates.example.com/okkey/1.2.3/  ",
  ]) {
    assert.equal(buildCoreReleasePackageFromBaseUrl(base, "v1.2.3"), expected);
    const built = buildCoreReleasePackage({
      version: "v1.2.3",
      packageBaseUrl: base,
      privateKeyPem: keys.privateKeyPem,
      releasedAt: "2026-11-14T00:00:00.000Z",
    });
    assert.equal(built.feed.packages[0]?.packageUrl, expected);
    assert.equal(built.feed.packages[0]?.packageUrl.endsWith("/okkey-1.2.3.okpkg"), true);
    assertVerifiedCoreImages(built.packageBytes, keys.publicKeyPem, "1.2.3", "ghcr.io/okkeyapp");
  }

  const dir = mkdtempSync(path.join(tmpdir(), "okkey-core-feed-base-"));
  try {
    for (const base of [
      "https://updates.example.com/okkey/1.2.3",
      "https://updates.example.com/okkey/1.2.3/",
      "https://updates.example.com/okkey/1.2.3///",
    ]) {
      const result = runCoreReleaseCli(
        ["--version", "1.2.3", "--package-base-url", base, "--out", dir, "--released-at", "2026-11-14T00:00:00.000Z"],
        { OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem },
      );
      assert.equal(result.status, 0, `${base}: ${result.stderr}`);
      const feed = parseUpdateFeed(JSON.parse(readFileSync(path.join(dir, "feed.json"), "utf8")));
      assert.equal(feed.packages[0]?.packageUrl, expected);
      assertVerifiedCoreImages(
        readFileSync(path.join(dir, "okkey-1.2.3.okpkg")),
        keys.publicKeyPem,
        "1.2.3",
        "ghcr.io/okkeyapp",
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("OKKEY_CORE_PACKAGE_BASE_URL is used when the CLI flag is omitted, and the CLI flag wins", () => {
  const keys = generateUpdateKeyPair();
  const envBase = "https://env.example.com/okkey/1.2.3/";
  const cliBase = "https://cli.example.com/okkey/1.2.3///";
  const dir = mkdtempSync(path.join(tmpdir(), "okkey-core-feed-base-env-"));
  try {
    const fromEnv = runCoreReleaseCli(
      ["--version", "1.2.3", "--out", dir, "--released-at", "2026-11-14T00:00:00.000Z"],
      {
        OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem,
        OKKEY_CORE_PACKAGE_BASE_URL: envBase,
      },
    );
    assert.equal(fromEnv.status, 0, fromEnv.stderr);
    const envFeed = parseUpdateFeed(JSON.parse(readFileSync(path.join(dir, "feed.json"), "utf8")));
    assert.equal(envFeed.packages[0]?.packageUrl, "https://env.example.com/okkey/1.2.3/okkey-1.2.3.okpkg");
    assertVerifiedCoreImages(
      readFileSync(path.join(dir, "okkey-1.2.3.okpkg")),
      keys.publicKeyPem,
      "1.2.3",
      "ghcr.io/okkeyapp",
    );

    const fromCli = runCoreReleaseCli(
      [
        "--version",
        "1.2.3",
        "--package-base-url",
        cliBase,
        "--out",
        dir,
        "--released-at",
        "2026-11-14T00:00:00.000Z",
      ],
      {
        OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem,
        OKKEY_CORE_PACKAGE_BASE_URL: envBase,
      },
    );
    assert.equal(fromCli.status, 0, fromCli.stderr);
    const cliFeed = parseUpdateFeed(JSON.parse(readFileSync(path.join(dir, "feed.json"), "utf8")));
    assert.equal(cliFeed.packages[0]?.packageUrl, "https://cli.example.com/okkey/1.2.3/okkey-1.2.3.okpkg");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("package URL and package base URL options are mutually exclusive and one is required", () => {
  const keys = generateUpdateKeyPair();
  const dir = mkdtempSync(path.join(tmpdir(), "okkey-core-feed-conflict-"));
  const packageUrl =
    "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg";
  try {
    const bothFlags = runCoreReleaseCli(
      [
        "--version",
        "1.2.3",
        "--package-url",
        packageUrl,
        "--package-base-url",
        "https://updates.example.com/okkey/1.2.3",
        "--out",
        dir,
      ],
      { OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem },
    );
    assert.equal(bothFlags.status, 1);
    assert.match(bothFlags.stderr, /mutually exclusive/);

    const urlAndEnv = runCoreReleaseCli(
      ["--version", "1.2.3", "--package-url", packageUrl, "--out", dir],
      {
        OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem,
        OKKEY_CORE_PACKAGE_BASE_URL: "https://updates.example.com/okkey/1.2.3",
      },
    );
    assert.equal(urlAndEnv.status, 1);
    assert.match(urlAndEnv.stderr, /mutually exclusive/);

    const neither = runCoreReleaseCli(
      ["--version", "1.2.3", "--out", dir],
      { OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem },
    );
    assert.equal(neither.status, 1);
    assert.match(neither.stderr, /required/);

    const whitespaceEnv = runCoreReleaseCli(
      ["--version", "1.2.3", "--out", dir],
      {
        OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem,
        OKKEY_CORE_PACKAGE_BASE_URL: "   ",
      },
    );
    assert.equal(whitespaceEnv.status, 1);
    assert.match(whitespaceEnv.stderr, /required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("invalid package base URLs are rejected", () => {
  const keys = generateUpdateKeyPair();
  const invalid = [
    "https://user:pass@updates.example.com/okkey/1.2.3",
    "ftp://updates.example.com/okkey/1.2.3",
    "file:///tmp/okkey/1.2.3",
    "not a url",
  ];
  for (const base of invalid) {
    assert.throws(() => buildCoreReleasePackageFromBaseUrl(base, "1.2.3"));
    assert.throws(() =>
      buildCoreReleasePackage({
        version: "1.2.3",
        packageBaseUrl: base,
        privateKeyPem: keys.privateKeyPem,
      }),
    );
  }
  assert.throws(
    () => buildCoreReleasePackageFromBaseUrl("https://user:pass@updates.example.com/okkey/1.2.3", "1.2.3"),
    /credentials/,
  );
  assert.throws(() => buildCoreReleasePackageFromBaseUrl("ftp://updates.example.com/okkey/1.2.3", "1.2.3"), /http/);
  assert.throws(() => buildCoreReleasePackageFromBaseUrl("file:///tmp/okkey/1.2.3", "1.2.3"), /http/);
  assert.throws(() => buildCoreReleasePackageFromBaseUrl("not a url", "1.2.3"), /valid absolute http/);

  const dir = mkdtempSync(path.join(tmpdir(), "okkey-core-feed-bad-base-"));
  try {
    for (const base of invalid) {
      const result = runCoreReleaseCli(
        ["--version", "1.2.3", "--package-base-url", base, "--out", dir],
        { OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem },
      );
      assert.equal(result.status, 1, base);
      assert.equal(result.stderr.length > 0, true);
    }
    const credentials = runCoreReleaseCli(
      [
        "--version",
        "1.2.3",
        "--package-base-url",
        "https://user:pass@updates.example.com/okkey/1.2.3",
        "--out",
        dir,
      ],
      { OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem },
    );
    assert.match(credentials.stderr, /credentials/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("custom image registry flags and env rewrite api, web, and worker image names", () => {
  const keys = generateUpdateKeyPair();
  const custom = "registry.example.com/okkeyapp";
  const built = buildCoreReleasePackage({
    version: "1.2.3",
    packageUrl: "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg",
    imageRegistry: `${custom}/`,
    privateKeyPem: keys.privateKeyPem,
    releasedAt: "2026-11-14T00:00:00.000Z",
  });
  assertVerifiedCoreImages(built.packageBytes, keys.publicKeyPem, "1.2.3", custom);
  assert.equal(normalizeCoreReleaseImageRegistry(" registry.example.com/okkeyapp/ "), custom);
  assert.equal(resolveCoreReleaseImageRegistry(undefined, "  "), CORE_RELEASE_IMAGE_REGISTRY);
  assert.equal(
    resolveCoreReleaseImageRegistry("cli.example.com/okkeyapp", "env.example.com/okkeyapp"),
    "cli.example.com/okkeyapp",
  );

  const dir = mkdtempSync(path.join(tmpdir(), "okkey-core-feed-registry-"));
  const packageUrl =
    "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg";
  try {
    const fromFlag = runCoreReleaseCli(
      [
        "--version",
        "1.2.3",
        "--package-url",
        packageUrl,
        "--image-registry",
        "registry.example.com/okkeyapp/",
        "--out",
        dir,
        "--released-at",
        "2026-11-14T00:00:00.000Z",
      ],
      { OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem },
    );
    assert.equal(fromFlag.status, 0, fromFlag.stderr);
    assertVerifiedCoreImages(
      readFileSync(path.join(dir, "okkey-1.2.3.okpkg")),
      keys.publicKeyPem,
      "1.2.3",
      custom,
    );

    const fromEnv = runCoreReleaseCli(
      [
        "--version",
        "1.2.3",
        "--package-url",
        packageUrl,
        "--out",
        dir,
        "--released-at",
        "2026-11-14T00:00:00.000Z",
      ],
      {
        OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem,
        OKKEY_CORE_IMAGE_REGISTRY: "registry.example.com/okkeyapp/",
      },
    );
    assert.equal(fromEnv.status, 0, fromEnv.stderr);
    assertVerifiedCoreImages(
      readFileSync(path.join(dir, "okkey-1.2.3.okpkg")),
      keys.publicKeyPem,
      "1.2.3",
      custom,
    );

    const cliWins = runCoreReleaseCli(
      [
        "--version",
        "1.2.3",
        "--package-url",
        packageUrl,
        "--image-registry",
        "cli.example.com/okkeyapp",
        "--out",
        dir,
        "--released-at",
        "2026-11-14T00:00:00.000Z",
      ],
      {
        OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem,
        OKKEY_CORE_IMAGE_REGISTRY: "env.example.com/okkeyapp",
      },
    );
    assert.equal(cliWins.status, 0, cliWins.stderr);
    assertVerifiedCoreImages(
      readFileSync(path.join(dir, "okkey-1.2.3.okpkg")),
      keys.publicKeyPem,
      "1.2.3",
      "cli.example.com/okkeyapp",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("invalid image registry values are rejected", () => {
  const keys = generateUpdateKeyPair();
  const invalid = ["/", "https://registry.example.com/okkeyapp", "registry.example.com/okkey app", "ghcr.io/okkeyapp@evil"];
  for (const registry of invalid) {
    assert.throws(() => normalizeCoreReleaseImageRegistry(registry));
    assert.throws(() =>
      buildCoreReleasePackage({
        version: "1.2.3",
        packageUrl: "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg",
        imageRegistry: registry,
        privateKeyPem: keys.privateKeyPem,
      }),
    );
  }

  const dir = mkdtempSync(path.join(tmpdir(), "okkey-core-feed-bad-registry-"));
  try {
    for (const registry of invalid) {
      const result = runCoreReleaseCli(
        [
          "--version",
          "1.2.3",
          "--package-url",
          "https://github.com/okkeyapp/okkey/releases/download/v1.2.3/okkey-1.2.3.okpkg",
          "--image-registry",
          registry,
          "--out",
          dir,
        ],
        { OKKEY_CORE_RELEASE_SIGNING_KEY: keys.privateKeyPem },
      );
      assert.equal(result.status, 1, registry);
      assert.equal(result.stderr.trim().length > 0, true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
