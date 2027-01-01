import test from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  OKKEY_COSIGN_DEFAULT_IDENTITY_REGEXP,
  resolveCosignIdentity,
} from "../src/update-agent/cosign-identity.ts";
import { buildCosignKeyVerifyArgs } from "../src/update-agent/cosign-offline.ts";
import {
  COSIGN_TRUSTED_PUBLIC_KEY_ENV,
  OKKEY_COSIGN_RELEASE_PUBKEY,
  resolveTrustedCosignPublicKey,
} from "../src/update-agent/cosign-release-key.ts";
import {
  verifyDigestRef,
  verifyPackageImageSignatures,
  type CosignRunner,
  type CosignRunResult,
} from "../src/update-agent/cosign-verify.ts";
import {
  buildOfflineMaterialArchive,
  COSIGN_DOCKER_OFFLINE_DIR,
  planOfflinePathStaging,
} from "../src/update-agent/docker-cosign.ts";
import { writeMinimalOciLayout } from "../src/update-agent/oci-layout.ts";
import { imageRepository, type UpdateApplyEngine } from "../src/update-agent/apply.ts";
import { SystemUpdateError } from "../src/system-updates/errors.ts";

const API_IMAGE = "ghcr.io/okkeyapp/api:1.1.0";
const DIGEST_A = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function spki(pem: string): string {
  return createPublicKey(pem).export({ type: "spki", format: "pem" }).toString();
}

function generateCosignPublicKeyPem(): string {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return publicKey.export({ type: "spki", format: "pem" }).toString();
}

function result(ok: boolean, stderr = ""): CosignRunResult {
  return {
    ok,
    exitCode: ok ? 0 : 1,
    stdout: ok ? "verified" : "",
    stderr,
    timedOut: false,
    missingBinary: false,
  };
}

/**
 * Simulates cosign v3 on a `cosign save` directory:
 * - keyed verify passes only when the `--key` file matches the signer key and,
 *   offline, `--trusted-root` is present (otherwise cosign needs TUF);
 * - keyless verify passes only for the signed identity.
 */
function fakeCosign(options: {
  keyedSignerPem?: string;
  keylessIdentity?: string;
}): { runner: CosignRunner; calls: string[][]; keyFiles: string[] } {
  const calls: string[][] = [];
  const keyFiles: string[] = [];
  const runner: CosignRunner = async (args) => {
    calls.push([...args]);
    if (args.includes("--insecure-ignore-tlog")) {
      return result(false, "--insecure-ignore-tlog must not be used");
    }
    const keyIdx = args.indexOf("--key");
    if (keyIdx >= 0) {
      const pem = readFileSync(args[keyIdx + 1]!, "utf8");
      keyFiles.push(pem);
      if (args.includes("--offline") && !args.includes("--trusted-root")) {
        return result(false, "unable to fetch trusted root from TUF");
      }
      const ok = Boolean(options.keyedSignerPem) && spki(pem) === spki(options.keyedSignerPem!);
      return result(ok, ok ? "" : "no matching signatures");
    }
    const identityIdx = args.indexOf("--certificate-identity-regexp");
    const identity = identityIdx >= 0 ? args[identityIdx + 1] : "";
    const ok = Boolean(options.keylessIdentity) && identity === options.keylessIdentity;
    return result(ok, ok ? "" : "no matching signatures");
  };
  return { runner, calls, keyFiles };
}

async function offlineFixture(): Promise<{
  material: { trustedRootPath: string; localImageDirs: Record<string, string> };
  configDigest: string;
  manifestDigest: string;
}> {
  const root = mkdtempSync(path.join(tmpdir(), "okkey-cosign-keyed-offline-"));
  const trustedRootPath = path.join(root, "trusted_root.json");
  writeFileSync(trustedRootPath, "{}\n");
  const dir = path.join(root, "cosign", "api");
  mkdirSync(dir, { recursive: true });
  const written = await writeMinimalOciLayout(dir, { seed: "api" });
  return {
    material: { trustedRootPath, localImageDirs: { api: dir } },
    configDigest: written.configDigest,
    manifestDigest: written.manifestDigest,
  };
}

function engine(input: { configDigest: string; manifestDigest?: string }): UpdateApplyEngine {
  return {
    async pullImage() {},
    async imageExists() {
      return true;
    },
    async resolveImageDigest(image: string) {
      if (input.manifestDigest) {
        return `${imageRepository(image)}@${input.manifestDigest}`;
      }
      return `${imageRepository(image)}@${DIGEST_A}`;
    },
    async resolveLocalImageId() {
      return input.configDigest;
    },
    async findServiceContainer(_project, service) {
      return { id: service, name: service, service, image: "old" };
    },
    async replaceContainer() {
      return { async rollback() {}, async commit() {} };
    },
    async readEnvFile() {
      return "";
    },
    async writeEnvFile() {},
  };
}

async function verifyIsolated(input: {
  runner: CosignRunner;
  processEnv?: NodeJS.ProcessEnv;
  image?: string;
}): Promise<Record<string, string>> {
  const fixture = await offlineFixture();
  return await verifyPackageImageSignatures({
    images: { api: input.image ?? API_IMAGE },
    component: "okkey",
    envFileContents: "",
    engine: engine(fixture),
    isolated: true,
    offlineMaterial: fixture.material,
    processEnv: input.processEnv ?? {},
    runCosign: input.runner,
  });
}

function assertSignatureInvalid(error: unknown): true {
  assert.ok(error instanceof SystemUpdateError);
  assert.equal(error.code, "IMAGE_SIGNATURE_INVALID");
  return true;
}

test("offline keyed args include --trusted-root and never --insecure-ignore-tlog", () => {
  const args = buildCosignKeyVerifyArgs({
    keyPath: "/tmp/k/cosign.pub",
    offline: {
      trustedRootPath: "/opt/okkey/offline/trusted_root.json",
      localImageDir: "/opt/okkey/offline/cosign/api",
    },
  });
  assert.deepEqual(args, [
    "verify",
    "--key",
    "/tmp/k/cosign.pub",
    "--offline",
    "--local-image",
    "/opt/okkey/offline/cosign/api",
    "--trusted-root",
    "/opt/okkey/offline/trusted_root.json",
  ]);
  assert.equal(args.includes("--insecure-ignore-tlog"), false);

  const online = buildCosignKeyVerifyArgs({ keyPath: "/tmp/k/cosign.pub", digestRef: `r/api@${DIGEST_A}` });
  assert.deepEqual(online, ["verify", "--key", "/tmp/k/cosign.pub", `r/api@${DIGEST_A}`]);
});

test("offline keyed args fail closed without a trusted root path", () => {
  assert.throws(
    () =>
      buildCosignKeyVerifyArgs({
        keyPath: "/tmp/k/cosign.pub",
        offline: { trustedRootPath: "  ", localImageDir: "/opt/okkey/offline/cosign/api" },
      }),
    assertSignatureInvalid,
  );
});

test("offline keyed release signature is accepted with --trusted-root", async () => {
  const { runner, calls } = fakeCosign({ keyedSignerPem: OKKEY_COSIGN_RELEASE_PUBKEY });
  const fixture = await offlineFixture();
  const verified = await verifyPackageImageSignatures({
    images: { api: API_IMAGE },
    component: "okkey",
    envFileContents: "",
    engine: engine(fixture),
    isolated: true,
    offlineMaterial: fixture.material,
    processEnv: {},
    runCosign: runner,
  });
  assert.equal(verified.api, `ghcr.io/okkeyapp/api@${fixture.manifestDigest}`);
  const keyed = calls.find((args) => args.includes("--key"));
  assert.ok(keyed);
  assert.equal(keyed[keyed.indexOf("--trusted-root") + 1], fixture.material.trustedRootPath);
  assert.equal(keyed[keyed.indexOf("--local-image") + 1], fixture.material.localImageDirs.api);
  assert.ok(keyed.includes("--offline"));
});

test("offline signature from a different key is rejected when keyless also fails", async () => {
  const { runner } = fakeCosign({ keyedSignerPem: generateCosignPublicKeyPem() });
  await assert.rejects(() => verifyIsolated({ runner }), assertSignatureInvalid);
});

test("offline unsigned image is rejected", async () => {
  const { runner, calls } = fakeCosign({});
  await assert.rejects(() => verifyIsolated({ runner }), assertSignatureInvalid);
  assert.equal(calls.length, 2);
});

test("offline keyless signature is still accepted when keyed verify fails", async () => {
  const { runner, calls } = fakeCosign({ keylessIdentity: OKKEY_COSIGN_DEFAULT_IDENTITY_REGEXP });
  await verifyIsolated({ runner });
  assert.equal(calls.length, 2);
});

test("offline keyed success still rejects a package digest not bound to the verified layout", async () => {
  const { runner } = fakeCosign({ keyedSignerPem: OKKEY_COSIGN_RELEASE_PUBKEY });
  const foreign = "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
  await assert.rejects(
    () => verifyIsolated({ runner, image: `ghcr.io/okkeyapp/api@${foreign}` }),
    (error: unknown) => {
      assertSignatureInvalid(error);
      assert.match((error as Error).message, /package digest does not match/i);
      return true;
    },
  );
});

test("default trusted cosign key equals the install.sh release key", () => {
  const installSh = readFileSync(
    new URL("../../../deploy/docker/install.sh", import.meta.url),
    "utf8",
  );
  const match = installSh.match(
    /OKKEY_COSIGN_RELEASE_PUBKEY='(-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----)'/,
  );
  assert.ok(match, "install.sh must embed OKKEY_COSIGN_RELEASE_PUBKEY");
  assert.equal(match[1]!.trim(), OKKEY_COSIGN_RELEASE_PUBKEY.trim());

  const resolved = resolveTrustedCosignPublicKey({});
  assert.equal(spki(resolved), spki(match[1]!));
  const key = createPublicKey(resolved);
  assert.equal(key.asymmetricKeyType, "ec");
  assert.equal(key.asymmetricKeyDetails?.namedCurve, "prime256v1");
});

test("empty or whitespace cosign key override uses the embedded key", () => {
  assert.equal(
    spki(resolveTrustedCosignPublicKey({ [COSIGN_TRUSTED_PUBLIC_KEY_ENV]: "" })),
    spki(OKKEY_COSIGN_RELEASE_PUBKEY),
  );
  assert.equal(
    spki(resolveTrustedCosignPublicKey({ [COSIGN_TRUSTED_PUBLIC_KEY_ENV]: "  \n " })),
    spki(OKKEY_COSIGN_RELEASE_PUBKEY),
  );
});

test("non-empty cosign key override (PEM or literal \\n) is written to the verify key file", async () => {
  const override = generateCosignPublicKeyPem();
  for (const value of [override, override.trim().replace(/\n/g, "\\n")]) {
    const processEnv = { [COSIGN_TRUSTED_PUBLIC_KEY_ENV]: value };
    assert.equal(spki(resolveTrustedCosignPublicKey(processEnv)), spki(override));

    const offline = fakeCosign({ keyedSignerPem: override });
    await verifyIsolated({ runner: offline.runner, processEnv });
    assert.equal(offline.keyFiles.length, 1);
    assert.equal(spki(offline.keyFiles[0]!), spki(override));

    const online = fakeCosign({ keyedSignerPem: override });
    await verifyDigestRef({
      digestRef: `ghcr.io/okkeyapp/api@${DIGEST_A}`,
      imageLabel: API_IMAGE,
      identity: resolveCosignIdentity({ component: "okkey", processEnv: {}, envFileContents: "" }),
      runCosign: online.runner,
      timeoutMs: 1_000,
      processEnv,
    });
    assert.equal(spki(online.keyFiles[0]!), spki(override));
  }
});

test("cosign key override replaces the embedded key (release signature no longer trusted by key)", async () => {
  const { runner } = fakeCosign({ keyedSignerPem: OKKEY_COSIGN_RELEASE_PUBKEY });
  await assert.rejects(
    () =>
      verifyIsolated({
        runner,
        processEnv: { [COSIGN_TRUSTED_PUBLIC_KEY_ENV]: generateCosignPublicKeyPem() },
      }),
    assertSignatureInvalid,
  );
});

test("invalid non-empty cosign key override fails closed before cosign runs", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const invalid = [
    "not-a-key",
    "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
    privatePem,
  ];
  for (const value of invalid) {
    const processEnv = { [COSIGN_TRUSTED_PUBLIC_KEY_ENV]: value };
    assert.throws(() => resolveTrustedCosignPublicKey(processEnv), assertSignatureInvalid);

    let ran = 0;
    const runner: CosignRunner = async () => {
      ran += 1;
      return result(true);
    };
    await assert.rejects(() => verifyIsolated({ runner, processEnv }), assertSignatureInvalid);
    await assert.rejects(
      () =>
        verifyPackageImageSignatures({
          images: { api: API_IMAGE },
          component: "okkey",
          envFileContents: "",
          engine: engine({ configDigest: DIGEST_A }),
          processEnv,
          runCosign: runner,
        }),
      assertSignatureInvalid,
    );
    await assert.rejects(
      () =>
        verifyDigestRef({
          digestRef: `ghcr.io/okkeyapp/api@${DIGEST_A}`,
          imageLabel: API_IMAGE,
          identity: resolveCosignIdentity({ component: "okkey", processEnv: {}, envFileContents: "" }),
          runCosign: runner,
          timeoutMs: 1_000,
          processEnv,
        }),
      assertSignatureInvalid,
    );
    assert.equal(ran, 0);
  }
});

test("docker staging copies --key, --trusted-root and --local-image for keyed offline verify", async () => {
  const installDir = mkdtempSync(path.join(tmpdir(), "okkey-install-"));
  const offlineDir = path.join(installDir, "offline");
  const trustedRootPath = path.join(offlineDir, "trusted_root.json");
  const localImageDir = path.join(offlineDir, "cosign", "api");
  mkdirSync(localImageDir, { recursive: true });
  writeFileSync(trustedRootPath, '{"root":true}\n');
  writeFileSync(path.join(localImageDir, "index.json"), "{}\n");
  const keyDir = mkdtempSync(path.join(tmpdir(), "okkey-cosign-pub-"));
  const keyPath = path.join(keyDir, "cosign.pub");
  writeFileSync(keyPath, OKKEY_COSIGN_RELEASE_PUBKEY);

  const args = buildCosignKeyVerifyArgs({
    keyPath,
    offline: { trustedRootPath, localImageDir },
  });
  // Key file lives in the OS temp dir, outside the host-visible install dir: must copy, not bind.
  const planned = planOfflinePathStaging(args, {
    OKKEY_COSIGN_OFFLINE_HOST_BIND: "1",
    OKKEY_INSTALL_DIR: installDir,
  });
  assert.equal(planned.bind, undefined);
  assert.ok(planned.copy);
  assert.equal(planned.copy.keyHost, keyPath);
  assert.equal(planned.copy.trustedRootHost, trustedRootPath);
  assert.equal(planned.copy.localImageHost, localImageDir);
  const c = planned.containerArgs;
  assert.equal(c[c.indexOf("--key") + 1], `${COSIGN_DOCKER_OFFLINE_DIR}/cosign.pub`);
  assert.equal(c[c.indexOf("--trusted-root") + 1], `${COSIGN_DOCKER_OFFLINE_DIR}/trusted_root.json`);
  assert.equal(c[c.indexOf("--local-image") + 1], `${COSIGN_DOCKER_OFFLINE_DIR}/local-image`);
  assert.ok(c.includes("--offline"));

  const archive = (await buildOfflineMaterialArchive(planned.copy)).toString("latin1");
  assert.ok(archive.includes("okkey-cosign-offline/cosign.pub"));
  assert.ok(archive.includes("okkey-cosign-offline/trusted_root.json"));
  assert.ok(archive.includes("okkey-cosign-offline/local-image/index.json"));
  assert.ok(archive.includes(OKKEY_COSIGN_RELEASE_PUBKEY.split("\n")[1]!));
  assert.ok(archive.includes('{"root":true}'));

  // All three paths under the install dir: bind-mount keeps host paths.
  const keyInside = path.join(offlineDir, "cosign.pub");
  writeFileSync(keyInside, OKKEY_COSIGN_RELEASE_PUBKEY);
  const bound = planOfflinePathStaging(
    buildCosignKeyVerifyArgs({ keyPath: keyInside, offline: { trustedRootPath, localImageDir } }),
    { OKKEY_COSIGN_OFFLINE_HOST_BIND: "1", OKKEY_INSTALL_DIR: installDir },
  );
  assert.ok(bound.bind);
  assert.equal(bound.copy, undefined);
  assert.equal(bound.containerArgs[bound.containerArgs.indexOf("--trusted-root") + 1], trustedRootPath);
});
