import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createHttpUpdateAgentClient } from "../src/system-updates/agent-client.ts";
import { buildCoreReleasePackage } from "../src/system-updates/build-core-release-package.ts";
import { SystemUpdateError } from "../src/system-updates/errors.ts";
import { runKeyStatementCli } from "../src/system-updates/key-statement-cli.ts";
import { BUNDLE_KEY_STATEMENTS_PATH, buildOfflineBundle } from "../src/system-updates/offline-bundle.ts";
import {
  generateUpdateKeyPair,
  KEY_STATEMENT_FORMAT,
  parseUpdateFeed,
  signOfflinePackage,
  verifyOfflinePackage,
  type OfflinePackagePayload,
  type SignedKeyStatement,
  type UpdateKeyChannel,
} from "../src/system-updates/package-format.ts";
import { createSystemUpdateService, type UpdateJob } from "../src/system-updates/service.ts";
import { DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY_SHA256 } from "../src/system-updates/trusted-key.ts";
import {
  applyKeyStatements,
  emptyChannelTrustState,
  keyringFromPublicKeys,
  keyringWithState,
  MAX_TRUSTED_KEY_SLOTS,
  parseTrustedPublicKey,
  resolveConfiguredKeyring,
  signKeyStatement,
  TRUSTED_KEY_SLOT_ENVS,
  type UpdateKeyring,
} from "../src/system-updates/update-keyring.ts";
import { imageRepository } from "../src/update-agent/apply.ts";
import type { VerifiedImageDigests } from "../src/update-agent/cosign-verify.ts";
import { createUpdateAgent } from "../src/update-agent/server.ts";
import {
  fileTrustStore,
  memoryTrustStore,
  mergeChannelState,
  type TrustStore,
} from "../src/update-agent/trust-store.ts";

type KeyPair = { publicKeyPem: string; privateKeyPem: string; keyId: string };

function keyPair(): KeyPair {
  const keys = generateUpdateKeyPair();
  return { ...keys, keyId: parseTrustedPublicKey(keys.publicKeyPem).keyId };
}

const corePayload = (overrides: Partial<OfflinePackagePayload> = {}): OfflinePackagePayload => ({
  format: "okkey-offline-package",
  formatVersion: 1,
  component: "okkey",
  version: "1.1.0",
  fromVersion: "1.0.0",
  summary: "Key rotation tests",
  releasedAt: "2026-12-22T00:00:00.000Z",
  imageTag: "1.1.0",
  images: {
    api: "ghcr.io/okkeyapp/api:1.1.0",
    web: "ghcr.io/okkeyapp/web:1.1.0",
    worker: "ghcr.io/okkeyapp/worker:1.1.0",
  },
  ...overrides,
});

const enterprisePayload = (overrides: Partial<OfflinePackagePayload> = {}): OfflinePackagePayload => ({
  format: "okkey-offline-package",
  formatVersion: 1,
  component: "enterprise",
  version: "2.0.0",
  fromVersion: "1.0.0",
  summary: "Enterprise key rotation tests",
  releasedAt: "2026-12-22T00:00:00.000Z",
  imageTag: "2.0.0",
  minCoreVersion: "1.1.0",
  images: {
    "enterprise-api": "ghcr.io/example/enterprise-api:2.0.0",
    "enterprise-web": "ghcr.io/example/enterprise-web:2.0.0",
    "enterprise-worker": "ghcr.io/example/enterprise-worker:2.0.0",
  },
  ...overrides,
});

function trustStatement(channel: UpdateKeyChannel, signer: KeyPair, target: KeyPair): SignedKeyStatement {
  return signKeyStatement({
    channel,
    action: "trust",
    signerPrivateKeyPem: signer.privateKeyPem,
    publicKey: target.publicKeyPem,
    issuedAt: "2026-12-22T00:00:00.000Z",
  });
}

function revokeStatement(channel: UpdateKeyChannel, signer: KeyPair, keyId: string): SignedKeyStatement {
  return signKeyStatement({
    channel,
    action: "revoke",
    signerPrivateKeyPem: signer.privateKeyPem,
    keyId,
    issuedAt: "2026-12-22T00:00:00.000Z",
    reason: "rotated",
  });
}

function expectCode(fn: () => unknown, code: string): SystemUpdateError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof SystemUpdateError, `expected SystemUpdateError ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, caught.message);
  return caught;
}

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

const STUB_DIGESTS = stubVerifiedDigests({
  ...corePayload().images,
  ...enterprisePayload().images,
});

function recordingEngine(calls: string[]) {
  return {
    async pullImage() {
      calls.push("pull");
    },
    async imageExists() {
      return true;
    },
    async resolveImageDigest(image: string) {
      return `${imageRepository(image)}@sha256:${"ab".repeat(32)}`;
    },
    async findServiceContainer(_project: string, service: string) {
      return { id: service, name: service, service, image: "old" };
    },
    async replaceContainer(container: { service: string }) {
      calls.push(`replace:${container.service}`);
      return {
        async rollback() {
          calls.push(`rollback:${container.service}`);
        },
        async commit() {},
      };
    },
  };
}

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "okkey-key-rotation-"));
}

function makeAgent(input: {
  core?: UpdateKeyring;
  enterprise?: UpdateKeyring;
  trustStore?: TrustStore;
  calls?: string[];
  isolated?: boolean;
}) {
  const dir = tempDir();
  const envFile = path.join(dir, ".env");
  writeFileSync(envFile, "OKKEY_IMAGE_TAG=1.4.0\n");
  return createUpdateAgent({
    token: "secret",
    publicKeyPem: "",
    ...(input.core ? { coreKeyring: input.core } : {}),
    ...(input.enterprise ? { enterpriseKeyring: input.enterprise } : {}),
    ...(input.trustStore ? { trustStore: input.trustStore } : {}),
    isolated: input.isolated ?? true,
    project: "okkey",
    envFilePath: envFile,
    engine: recordingEngine(input.calls ?? []),
    verifiedDigests: STUB_DIGESTS,
  });
}

async function postJob(agent: ReturnType<typeof createUpdateAgent>, document: unknown): Promise<UpdateJob> {
  const raw = JSON.stringify(document);
  const request = {
    method: "POST",
    url: "/v1/jobs",
    headers: { authorization: "Bearer secret" },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(raw);
    },
  } as unknown as IncomingMessage;
  const response = new MockResponse();
  await agent.handler(request, response as unknown as ServerResponse);
  assert.equal(response.statusCode, 202, response.body);
  await agent.settle();
  const id = (JSON.parse(response.body) as { job: UpdateJob }).job.id;
  const job = agent.jobs.get(id);
  assert.ok(job);
  return job;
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

// ---------------------------------------------------------------------------
// Trusted key slots
// ---------------------------------------------------------------------------

test("core key set keeps the built-in default when no slot is configured", () => {
  const keyring = resolveConfiguredKeyring("core", {});
  assert.equal(keyring.problems.length, 0);
  assert.deepEqual(
    keyring.trusted.map((key) => [key.keyId, key.source]),
    [[DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY_SHA256, "builtin"]],
  );
  assert.equal(resolveConfiguredKeyring("enterprise", {}).trusted.length, 0);
});

test("single-key env stays backward compatible for both channels", () => {
  const core = keyPair();
  const enterprise = keyPair();
  const env = {
    OKKEY_UPDATE_TRUSTED_PUBLIC_KEY: core.publicKeyPem.replace(/\n/g, "\\n"),
    OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY: enterprise.publicKeyPem,
  };
  const coreKeyring = resolveConfiguredKeyring("core", env);
  const enterpriseKeyring = resolveConfiguredKeyring("enterprise", env);
  assert.deepEqual(coreKeyring.trusted.map((key) => key.keyId), [core.keyId]);
  assert.deepEqual(enterpriseKeyring.trusted.map((key) => key.keyId), [enterprise.keyId]);

  const signed = signOfflinePackage(corePayload(), core.privateKeyPem);
  assert.equal(verifyOfflinePackage(signed, coreKeyring).keyId, core.keyId);
  const legacyEnvelope = { payload: signed.payload, signature: signed.signature };
  assert.equal(verifyOfflinePackage(legacyEnvelope, coreKeyring).payload.version, "1.1.0");
  assert.equal(verifyOfflinePackage(legacyEnvelope, core.publicKeyPem).payload.version, "1.1.0");

  const enterpriseSigned = signOfflinePackage(enterprisePayload(), enterprise.privateKeyPem);
  verifyOfflinePackage(enterpriseSigned, enterpriseKeyring);
  expectCode(() => verifyOfflinePackage(enterpriseSigned, coreKeyring), "TRUST_KEY_UNKNOWN");
});

test("a package verified by any of the three slots is accepted", () => {
  for (const channel of ["core", "enterprise"] as const) {
    const keys = [keyPair(), keyPair(), keyPair()];
    const slots = TRUSTED_KEY_SLOT_ENVS[channel];
    const env = Object.fromEntries(slots.map((name, index) => [name, keys[index]?.publicKeyPem ?? ""]));
    const keyring = resolveConfiguredKeyring(channel, env);
    assert.equal(keyring.trusted.length, MAX_TRUSTED_KEY_SLOTS);
    assert.equal(keyring.problems.length, 0);
    const build = channel === "core" ? corePayload : enterprisePayload;
    for (const key of keys) {
      assert.equal(verifyOfflinePackage(signOfflinePackage(build(), key.privateKeyPem), keyring).keyId, key.keyId);
    }
  }
});

test("core slots 2 and 3 extend the built-in default when slot 1 is empty", () => {
  const second = keyPair();
  const keyring = resolveConfiguredKeyring("core", { OKKEY_UPDATE_TRUSTED_PUBLIC_KEY_2: second.publicKeyPem });
  assert.deepEqual(
    keyring.trusted.map((key) => key.keyId),
    [DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY_SHA256, second.keyId],
  );
});

test("more than three slots or an invalid key fails verification closed", () => {
  const keys = [keyPair(), keyPair(), keyPair(), keyPair()];
  const tooMany = resolveConfiguredKeyring("enterprise", {
    OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY: keys[0]?.publicKeyPem,
    OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY_2: keys[1]?.publicKeyPem,
    OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY_3: keys[2]?.publicKeyPem,
    OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY_4: keys[3]?.publicKeyPem,
  });
  assert.match(tooMany.problems.join(), /OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY_4: at most 3/);
  const error = expectCode(
    () => verifyOfflinePackage(signOfflinePackage(enterprisePayload(), keys[0]?.privateKeyPem ?? ""), tooMany),
    "TRUST_KEY_INVALID",
  );
  assert.match(error.message, /_4/);

  assert.throws(
    () => keyringFromPublicKeys("core", keys.map((key) => key.publicKeyPem)),
    /at most 3 trusted core keys/,
  );

  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" });
  const invalid = resolveConfiguredKeyring("core", {
    OKKEY_UPDATE_TRUSTED_PUBLIC_KEY: "not-a-key",
    OKKEY_UPDATE_TRUSTED_PUBLIC_KEY_2: rsa.toString(),
  });
  assert.match(invalid.problems[0] ?? "", /^OKKEY_UPDATE_TRUSTED_PUBLIC_KEY: /);
  assert.match(invalid.problems[1] ?? "", /OKKEY_UPDATE_TRUSTED_PUBLIC_KEY_2: public key must be ed25519/);
  expectCode(
    () => verifyOfflinePackage(signOfflinePackage(corePayload(), keys[0]?.privateKeyPem ?? ""), invalid),
    "TRUST_KEY_INVALID",
  );
});

test("an unknown signer is reported as a possibly missed rollover", () => {
  const trusted = keyPair();
  const unknown = keyPair();
  const keyring = keyringFromPublicKeys("core", [trusted.publicKeyPem]);
  const signed = signOfflinePackage(corePayload(), unknown.privateKeyPem);
  const error = expectCode(() => verifyOfflinePackage(signed, keyring), "TRUST_KEY_UNKNOWN");
  assert.match(error.message, /missed a signing key rollover/);
  assert.match(error.message, new RegExp(unknown.keyId.slice(0, 16)));
  assert.match(error.message, /OKKEY_UPDATE_TRUSTED_PUBLIC_KEY_2/);
  const { keyId: _ignored, ...withoutHint } = signed;
  expectCode(() => verifyOfflinePackage(withoutHint, keyring), "SIGNATURE_INVALID");
  expectCode(() => verifyOfflinePackage({ payload: signed.payload }, keyring), "SIGNATURE_MISSING");
});

// ---------------------------------------------------------------------------
// Local revocation
// ---------------------------------------------------------------------------

test("env revocation rejects the revoked slot and keeps the remaining slot working", () => {
  const first = keyPair();
  const second = keyPair();
  const keyring = resolveConfiguredKeyring("core", {
    OKKEY_UPDATE_TRUSTED_PUBLIC_KEY: first.publicKeyPem,
    OKKEY_UPDATE_TRUSTED_PUBLIC_KEY_2: second.publicKeyPem,
    OKKEY_UPDATE_REVOKED_KEY_IDS: ` ${first.keyId.toUpperCase()} ,`,
  });
  assert.deepEqual(keyring.trusted.map((key) => key.keyId), [second.keyId]);
  const revoked = signOfflinePackage(corePayload(), first.privateKeyPem);
  expectCode(() => verifyOfflinePackage(revoked, keyring), "KEY_REVOKED");
  const { keyId: _hint, ...noHint } = revoked;
  expectCode(() => verifyOfflinePackage(noHint, keyring), "KEY_REVOKED");
  verifyOfflinePackage(signOfflinePackage(corePayload(), second.privateKeyPem), keyring);

  const builtinRevoked = resolveConfiguredKeyring("core", {
    OKKEY_UPDATE_REVOKED_KEY_IDS: DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY_SHA256,
  });
  assert.equal(builtinRevoked.trusted.length, 0);
  const missing = expectCode(
    () => verifyOfflinePackage(signOfflinePackage(corePayload(), first.privateKeyPem), builtinRevoked),
    "TRUST_KEY_MISSING",
  );
  assert.match(missing.message, /revoked/);

  const malformed = resolveConfiguredKeyring("enterprise", {
    OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY: second.publicKeyPem,
    OKKEY_UPDATE_ENTERPRISE_REVOKED_KEY_IDS: "abc",
  });
  assert.match(malformed.problems.join(), /OKKEY_UPDATE_ENTERPRISE_REVOKED_KEY_IDS: abc/);
});

// ---------------------------------------------------------------------------
// Signed rollover and revocation statements
// ---------------------------------------------------------------------------

for (const channel of ["core", "enterprise"] as const) {
  const build = channel === "core" ? corePayload : enterprisePayload;

  test(`${channel}: a rollover signed by a trusted key adds the new key`, () => {
    const current = keyPair();
    const next = keyPair();
    const base = keyringFromPublicKeys(channel, [current.publicKeyPem]);
    const signed = signOfflinePackage(build(), next.privateKeyPem);
    expectCode(() => verifyOfflinePackage(signed, base), "TRUST_KEY_UNKNOWN");

    const result = applyKeyStatements(base, [trustStatement(channel, current, next)]);
    assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["applied"]);
    assert.deepEqual(result.added.map((entry) => [entry.keyId, entry.addedBy]), [[next.keyId, current.keyId]]);
    assert.equal(verifyOfflinePackage(signed, result.keyring).keyId, next.keyId);
    verifyOfflinePackage(signOfflinePackage(build(), current.privateKeyPem), result.keyring);
    assert.equal(base.trusted.length, 1, "the input key set is not mutated");

    const again = applyKeyStatements(result.keyring, [trustStatement(channel, current, next)]);
    assert.deepEqual(again.outcomes.map((outcome) => outcome.status), ["unchanged"]);
    assert.equal(again.added.length, 0);
  });

  test(`${channel}: forged, tampered, untrusted, or revoked-signer rollovers are rejected`, () => {
    const current = keyPair();
    const attacker = keyPair();
    const target = keyPair();
    const base = keyringFromPublicKeys(channel, [current.publicKeyPem]);

    const forged = { ...trustStatement(channel, attacker, target), signerKeyId: current.keyId };
    const genuine = trustStatement(channel, current, target);
    const tampered = {
      ...genuine,
      statement: { ...genuine.statement, keyId: attacker.keyId, publicKey: attacker.publicKeyPem },
    };
    const untrusted = trustStatement(channel, attacker, target);
    const result = applyKeyStatements(base, [forged, tampered, untrusted]);
    assert.deepEqual(
      result.outcomes.map((outcome) => [outcome.status, outcome.reason]),
      [
        ["rejected", `signature by ${current.keyId.slice(0, 16)} is invalid`],
        ["rejected", `signature by ${current.keyId.slice(0, 16)} is invalid`],
        ["rejected", `signer key ${attacker.keyId.slice(0, 16)} is not trusted`],
      ],
    );
    assert.deepEqual(result.keyring.trusted.map((key) => key.keyId), [current.keyId]);
    expectCode(
      () => verifyOfflinePackage(signOfflinePackage(build(), attacker.privateKeyPem), result.keyring),
      "TRUST_KEY_UNKNOWN",
    );

    const revokedSigner = keyringFromPublicKeys(channel, [current.publicKeyPem], [current.keyId]);
    const fromRevoked = applyKeyStatements(revokedSigner, [trustStatement(channel, current, target)]);
    assert.equal(fromRevoked.outcomes[0]?.status, "rejected");
    assert.match(fromRevoked.outcomes[0]?.reason ?? "", /is revoked/);
    assert.equal(fromRevoked.keyring.trusted.length, 0);
  });

  test(`${channel}: a signed revocation rejects the revoked key and keeps the other slot`, () => {
    const first = keyPair();
    const second = keyPair();
    const base = keyringFromPublicKeys(channel, [first.publicKeyPem, second.publicKeyPem]);
    const result = applyKeyStatements(base, [revokeStatement(channel, second, first.keyId)]);
    assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["applied"]);
    assert.deepEqual(result.revoked.map((entry) => [entry.keyId, entry.revokedBy]), [[first.keyId, second.keyId]]);
    expectCode(() => verifyOfflinePackage(signOfflinePackage(build(), first.privateKeyPem), result.keyring), "KEY_REVOKED");
    verifyOfflinePackage(signOfflinePackage(build(), second.privateKeyPem), result.keyring);

    const newcomer = keyPair();
    const later = applyKeyStatements(result.keyring, [
      trustStatement(channel, first, newcomer),
      revokeStatement(channel, first, second.keyId),
      trustStatement(channel, second, first),
    ]);
    assert.deepEqual(
      later.outcomes.map((outcome) => outcome.status),
      ["rejected", "rejected", "rejected"],
    );
    assert.match(later.outcomes[0]?.reason ?? "", /signer key .* is revoked/);
    assert.match(later.outcomes[2]?.reason ?? "", /is revoked and cannot be trusted again/);
    assert.deepEqual(later.keyring.trusted.map((key) => key.keyId), [second.keyId]);
  });
}

test("statements apply deterministically: rotate and retire the old key in one batch", () => {
  const old = keyPair();
  const next = keyPair();
  const base = keyringFromPublicKeys("core", [old.publicKeyPem]);
  const batch = [revokeStatement("core", next, old.keyId), trustStatement("core", old, next)];
  const result = applyKeyStatements(base, batch);
  assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["applied", "applied"]);
  assert.deepEqual(result.keyring.trusted.map((key) => key.keyId), [next.keyId]);
  assert.deepEqual(result.keyring.revoked.map((key) => key.keyId), [old.keyId]);
  const reversed = applyKeyStatements(base, [...batch].reverse());
  assert.deepEqual(reversed.keyring.trusted.map((key) => key.keyId), [next.keyId]);
  assert.deepEqual(reversed.keyring.revoked.map((key) => key.keyId), [old.keyId]);
});

test("a self-revoked key's other statements in the same batch are ignored", () => {
  const compromised = keyPair();
  const backup = keyPair();
  const attacker = keyPair();
  const base = keyringFromPublicKeys("core", [compromised.publicKeyPem, backup.publicKeyPem]);
  const result = applyKeyStatements(base, [
    trustStatement("core", compromised, attacker),
    revokeStatement("core", compromised, compromised.keyId),
  ]);
  assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["rejected", "applied"]);
  assert.deepEqual(result.keyring.trusted.map((key) => key.keyId), [backup.keyId]);
});

test("persisted revocations are append-only", () => {
  const kept = keyPair();
  const dropped = keyPair();
  const first = mergeChannelState(emptyChannelTrustState(), {
    added: [
      { keyId: kept.keyId, publicKey: kept.publicKeyPem, addedBy: kept.keyId },
      { keyId: dropped.keyId, publicKey: dropped.publicKeyPem, addedBy: kept.keyId },
    ],
    revoked: [],
  });
  assert.equal(first.changed, true);
  const second = mergeChannelState(first.state, { added: [], revoked: [{ keyId: dropped.keyId }] });
  assert.deepEqual(second.state.trusted.map((entry) => entry.keyId), [kept.keyId]);
  assert.deepEqual(second.state.revoked.map((entry) => entry.keyId), [dropped.keyId]);
  const third = mergeChannelState(second.state, {
    added: [{ keyId: dropped.keyId, publicKey: dropped.publicKeyPem, addedBy: kept.keyId }],
    revoked: [],
  });
  assert.equal(third.changed, false);
  assert.deepEqual(third.state.revoked.map((entry) => entry.keyId), [dropped.keyId]);
});

test("rollover respects the three-slot limit and accepts a key once a slot is freed", () => {
  const keys = [keyPair(), keyPair(), keyPair()];
  const extra = keyPair();
  const full = keyringFromPublicKeys("enterprise", keys.map((key) => key.publicKeyPem));
  const signer = keys[0] as KeyPair;
  const rejected = applyKeyStatements(full, [trustStatement("enterprise", signer, extra)]);
  assert.equal(rejected.outcomes[0]?.status, "rejected");
  assert.match(rejected.outcomes[0]?.reason ?? "", /all 3 trusted key slots are in use/);

  const freed = applyKeyStatements(full, [
    trustStatement("enterprise", signer, extra),
    revokeStatement("enterprise", signer, keys[2]?.keyId ?? ""),
  ]);
  assert.deepEqual(freed.outcomes.map((outcome) => outcome.status), ["applied", "applied"]);
  assert.equal(freed.keyring.trusted.length, 3);
  assert.ok(freed.keyring.trusted.some((key) => key.keyId === extra.keyId));
});

test("channels are independent: a statement never crosses channels", () => {
  const core = keyPair();
  const enterprise = keyPair();
  const next = keyPair();
  const coreKeyring = keyringFromPublicKeys("core", [core.publicKeyPem]);
  const enterpriseKeyring = keyringFromPublicKeys("enterprise", [enterprise.publicKeyPem]);
  const coreRollover = trustStatement("core", core, next);
  assert.equal(applyKeyStatements(enterpriseKeyring, [coreRollover]).outcomes.length, 0);
  const crossSigned = trustStatement("enterprise", core, next);
  const result = applyKeyStatements(enterpriseKeyring, [crossSigned]);
  assert.equal(result.outcomes[0]?.status, "rejected");
  assert.match(result.outcomes[0]?.reason ?? "", /not trusted/);
  assert.equal(applyKeyStatements(coreKeyring, [crossSigned]).outcomes.length, 0);
});

test("malformed or unsupported statements are rejected without throwing", () => {
  const current = keyPair();
  const target = keyPair();
  const base = keyringFromPublicKeys("core", [current.publicKeyPem]);
  const genuine = trustStatement("core", current, target);
  const cases: Array<[SignedKeyStatement, RegExp]> = [
    [{ ...genuine, statement: { ...genuine.statement, formatVersion: 2 as 1 } }, /format version/],
    [{ ...genuine, statement: { ...genuine.statement, format: "other" as typeof KEY_STATEMENT_FORMAT } }, /format/],
    [{ ...genuine, statement: { ...genuine.statement, keyId: current.keyId } }, /does not match keyId/],
    [{ ...genuine, statement: { ...genuine.statement, publicKey: undefined } }, /requires publicKey/],
    [{ ...genuine, statement: { ...genuine.statement, issuedAt: "yesterday" } }, /issuedAt/],
  ];
  const result = applyKeyStatements(base, cases.map(([statement]) => statement));
  result.outcomes.forEach((outcome, index) => {
    assert.equal(outcome.status, "rejected");
    assert.match(outcome.reason ?? "", cases[index]?.[1] ?? /never/);
  });
  assert.deepEqual(result.keyring.trusted.map((key) => key.keyId), [current.keyId]);
});

test("statements carry no expiry and stay valid regardless of issuedAt", () => {
  const current = keyPair();
  const target = keyPair();
  const statement = signKeyStatement({
    channel: "core",
    action: "trust",
    signerPrivateKeyPem: current.privateKeyPem,
    publicKey: target.publicKeyPem,
    issuedAt: "2001-01-01T00:00:00.000Z",
  });
  assert.equal("expiresAt" in statement.statement, false);
  const result = applyKeyStatements(keyringFromPublicKeys("core", [current.publicKeyPem]), [statement]);
  assert.equal(result.outcomes[0]?.status, "applied");
});

test("persisted state re-applies revocations and fills only free slots", () => {
  const configured = keyPair();
  const adopted = keyPair();
  const revoked = keyPair();
  const base = keyringFromPublicKeys("core", [configured.publicKeyPem, revoked.publicKeyPem]);
  const keyring = keyringWithState(base, {
    trusted: [
      { keyId: adopted.keyId, publicKey: adopted.publicKeyPem, addedBy: configured.keyId },
      { keyId: revoked.keyId, publicKey: revoked.publicKeyPem, addedBy: configured.keyId },
    ],
    revoked: [{ keyId: revoked.keyId }],
  });
  assert.deepEqual(keyring.trusted.map((key) => key.keyId), [configured.keyId, adopted.keyId]);
  expectCode(
    () => verifyOfflinePackage(signOfflinePackage(corePayload(), revoked.privateKeyPem), keyring),
    "KEY_REVOKED",
  );

  const full = keyringFromPublicKeys("core", [keyPair(), keyPair(), keyPair()].map((key) => key.publicKeyPem));
  const overflow = keyringWithState(full, {
    trusted: [{ keyId: adopted.keyId, publicKey: adopted.publicKeyPem, addedBy: configured.keyId }],
    revoked: [],
  });
  assert.equal(overflow.trusted.length, 3);
  assert.match(overflow.notices.join(), /slots are in use/);
});

// ---------------------------------------------------------------------------
// feed.json schema
// ---------------------------------------------------------------------------

test("feeds without key statements parse exactly as before", () => {
  const feed = parseUpdateFeed({ schema: "okkey.update-feed.v1", packages: [] });
  assert.equal("keyStatements" in feed, false);
  const empty = parseUpdateFeed({ schema: "okkey.update-feed.v1", packages: [], keyStatements: [] });
  assert.equal("keyStatements" in empty, false);
});

test("feeds carry signed key statements and reject malformed ones", () => {
  const current = keyPair();
  const next = keyPair();
  const statement = trustStatement("core", current, next);
  const feed = parseUpdateFeed({ schema: "okkey.update-feed.v1", packages: [], keyStatements: [statement] });
  assert.deepEqual(feed.keyStatements, [statement]);
  for (const keyStatements of [
    { not: "an array" },
    [{ statement: statement.statement, signature: statement.signature }],
    [{ ...statement, signerKeyId: "short" }],
    Array.from({ length: 65 }, () => statement),
  ]) {
    expectCode(
      () => parseUpdateFeed({ schema: "okkey.update-feed.v1", packages: [], keyStatements }),
      "FEED_INVALID",
    );
  }
});

test("the core release builder publishes key statements in feed.json", () => {
  const current = keyPair();
  const next = keyPair();
  const statements = [trustStatement("core", current, next)];
  const built = buildCoreReleasePackage({
    version: "1.2.0",
    packageUrl: "https://github.com/okkeyapp/okkey/releases/download/v1.2.0/okkey-1.2.0.okpkg",
    privateKeyPem: next.privateKeyPem,
    releasedAt: "2026-12-22T00:00:00.000Z",
    keyStatements: statements,
  });
  const feed = parseUpdateFeed(JSON.parse(JSON.stringify(built.feed)));
  assert.deepEqual(feed.keyStatements, statements);
  const pkg = JSON.parse(built.packageBytes.toString("utf8")) as { keyId?: string };
  assert.equal(pkg.keyId, next.keyId);

  const base = keyringFromPublicKeys("core", [current.publicKeyPem]);
  const trusted = applyKeyStatements(base, feed.keyStatements ?? []).keyring;
  verifyOfflinePackage(pkg, trusted);

  const plain = buildCoreReleasePackage({
    version: "1.2.0",
    packageUrl: "https://github.com/okkeyapp/okkey/releases/download/v1.2.0/okkey-1.2.0.okpkg",
    privateKeyPem: current.privateKeyPem,
  });
  assert.equal("keyStatements" in plain.feed, false);
});

// ---------------------------------------------------------------------------
// Update agent: rollover, revocation, persistence
// ---------------------------------------------------------------------------

test("agent adopts a feed rollover, persists it, and keeps accepting the new key after restart", async () => {
  const current = keyPair();
  const next = keyPair();
  const statePath = path.join(tempDir(), "state", "update-trust-state.json");
  const configured = keyringFromPublicKeys("core", [current.publicKeyPem]);
  const calls: string[] = [];
  const agent = makeAgent({ core: configured, trustStore: fileTrustStore(statePath), calls });

  const unknown = await postJob(agent, signOfflinePackage(corePayload(), next.privateKeyPem));
  assert.equal(unknown.errorCode, "TRUST_KEY_UNKNOWN");
  assert.match(unknown.errorMessage ?? "", /missed a signing key rollover/);
  assert.equal(existsSync(statePath), false);
  assert.deepEqual(calls, []);

  const withRollover = await postJob(agent, {
    ...signOfflinePackage(corePayload(), next.privateKeyPem),
    keyStatements: [trustStatement("core", current, next)],
  });
  assert.equal(withRollover.status, "succeeded", withRollover.errorMessage);
  const saved = JSON.parse(readFileSync(statePath, "utf8")) as {
    format: string;
    channels: { core: { trusted: Array<{ keyId: string }> } };
  };
  assert.equal(saved.format, "okkey-update-trust-state");
  assert.deepEqual(saved.channels.core.trusted.map((entry) => entry.keyId), [next.keyId]);

  const restarted = makeAgent({ core: configured, trustStore: fileTrustStore(statePath) });
  const subsequent = await postJob(restarted, signOfflinePackage(corePayload({ version: "1.2.0" }), next.privateKeyPem));
  assert.notEqual(subsequent.errorCode, "TRUST_KEY_UNKNOWN");
  assert.equal(subsequent.status, "succeeded", subsequent.errorMessage);
});

test("agent persists a signed revocation so the revoked key is never re-accepted", async () => {
  const old = keyPair();
  const next = keyPair();
  const statePath = path.join(tempDir(), "update-trust-state.json");
  const configured = keyringFromPublicKeys("core", [old.publicKeyPem]);
  const agent = makeAgent({ core: configured, trustStore: fileTrustStore(statePath) });

  const rotated = await postJob(agent, {
    ...signOfflinePackage(corePayload(), next.privateKeyPem),
    keyStatements: [trustStatement("core", old, next), revokeStatement("core", next, old.keyId)],
  });
  assert.equal(rotated.status, "succeeded", rotated.errorMessage);

  const restarted = makeAgent({ core: configured, trustStore: fileTrustStore(statePath) });
  const oldSigned = await postJob(restarted, signOfflinePackage(corePayload(), old.privateKeyPem));
  assert.equal(oldSigned.errorCode, "KEY_REVOKED");

  const reTrust = await postJob(restarted, {
    ...signOfflinePackage(corePayload(), old.privateKeyPem),
    keyStatements: [trustStatement("core", next, old)],
  });
  assert.equal(reTrust.errorCode, "KEY_REVOKED");
  assert.match(reTrust.errorMessage ?? "", /cannot be trusted again/);

  const forgedRollover = await postJob(restarted, {
    ...signOfflinePackage(corePayload(), keyPair().privateKeyPem),
    keyStatements: [trustStatement("core", old, keyPair())],
  });
  assert.equal(forgedRollover.errorCode, "TRUST_KEY_UNKNOWN");
  assert.match(forgedRollover.errorMessage ?? "", /Key statements not applied: .*signer key .* is revoked/);

  const stillWorks = await postJob(restarted, signOfflinePackage(corePayload(), next.privateKeyPem));
  assert.equal(stillWorks.status, "succeeded", stillWorks.errorMessage);
});

test("agent applies enterprise rollover on the enterprise key set only", async () => {
  const core = keyPair();
  const enterprise = keyPair();
  const nextEnterprise = keyPair();
  const store = memoryTrustStore();
  const agent = makeAgent({
    core: keyringFromPublicKeys("core", [core.publicKeyPem]),
    enterprise: keyringFromPublicKeys("enterprise", [enterprise.publicKeyPem]),
    trustStore: store,
  });

  const crossChannel = await postJob(agent, {
    ...signOfflinePackage(enterprisePayload(), nextEnterprise.privateKeyPem),
    keyStatements: [trustStatement("core", core, nextEnterprise)],
  });
  assert.equal(crossChannel.errorCode, "TRUST_KEY_UNKNOWN");
  assert.deepEqual(store.read().enterprise.trusted, []);
  assert.deepEqual(store.read().core.trusted.map((entry) => entry.keyId), [nextEnterprise.keyId]);

  const rotated = await postJob(agent, {
    ...signOfflinePackage(enterprisePayload(), nextEnterprise.privateKeyPem),
    keyStatements: [trustStatement("enterprise", enterprise, nextEnterprise)],
  });
  assert.notEqual(rotated.errorCode, "TRUST_KEY_UNKNOWN", rotated.errorMessage);
  assert.equal(rotated.status, "succeeded", rotated.errorMessage);
  assert.deepEqual(store.read().enterprise.trusted.map((entry) => entry.keyId), [nextEnterprise.keyId]);

  const enterpriseRevoked = await postJob(agent, {
    ...signOfflinePackage(enterprisePayload(), enterprise.privateKeyPem),
    keyStatements: [revokeStatement("enterprise", nextEnterprise, enterprise.keyId)],
  });
  assert.equal(enterpriseRevoked.errorCode, "KEY_REVOKED");
  const coreUnaffected = await postJob(agent, signOfflinePackage(corePayload(), core.privateKeyPem));
  assert.equal(coreUnaffected.status, "succeeded", coreUnaffected.errorMessage);
});

test("agent fails closed on a corrupt trust state file", async () => {
  const key = keyPair();
  const statePath = path.join(tempDir(), "update-trust-state.json");
  writeFileSync(statePath, "{not json");
  const agent = makeAgent({
    core: keyringFromPublicKeys("core", [key.publicKeyPem]),
    trustStore: fileTrustStore(statePath),
  });
  const job = await postJob(agent, signOfflinePackage(corePayload(), key.privateKeyPem));
  assert.equal(job.errorCode, "TRUST_STATE_INVALID");
  writeFileSync(statePath, JSON.stringify({ format: "okkey-update-trust-state", formatVersion: 9 }));
  assert.equal((await postJob(agent, signOfflinePackage(corePayload(), key.privateKeyPem))).errorCode, "TRUST_STATE_INVALID");
});

test("agent rejects malformed key statements before verification", async () => {
  const key = keyPair();
  const agent = makeAgent({ core: keyringFromPublicKeys("core", [key.publicKeyPem]) });
  const job = await postJob(agent, {
    ...signOfflinePackage(corePayload(), key.privateKeyPem),
    keyStatements: "not-an-array",
  });
  assert.equal(job.errorCode, "PACKAGE_INVALID");
});

// ---------------------------------------------------------------------------
// Offline / isolated installs
// ---------------------------------------------------------------------------

test("isolated install consumes rollover and revocation from an offline bundle", async () => {
  const coreOld = keyPair();
  const coreNext = keyPair();
  const enterpriseOld = keyPair();
  const enterpriseNext = keyPair();
  const store = memoryTrustStore();
  const calls: string[] = [];
  const agent = makeAgent({
    core: keyringFromPublicKeys("core", [coreOld.publicKeyPem]),
    enterprise: keyringFromPublicKeys("enterprise", [enterpriseOld.publicKeyPem]),
    trustStore: store,
    calls,
    isolated: true,
  });
  const corePackage = Buffer.from(JSON.stringify(signOfflinePackage(corePayload(), coreNext.privateKeyPem)));
  const enterprisePackage = Buffer.from(
    JSON.stringify(signOfflinePackage(enterprisePayload(), enterpriseNext.privateKeyPem)),
  );

  const withoutStatements = buildOfflineBundle(corePackage, enterprisePackage).document;
  assert.ok(withoutStatements);
  const refused = await postJob(agent, withoutStatements);
  assert.equal(refused.errorCode, "TRUST_KEY_UNKNOWN");
  assert.deepEqual(calls, []);

  const built = buildOfflineBundle(corePackage, enterprisePackage, {
    keyStatements: [
      trustStatement("core", coreOld, coreNext),
      revokeStatement("core", coreNext, coreOld.keyId),
      trustStatement("enterprise", enterpriseOld, enterpriseNext),
    ],
  });
  assert.ok(built.document);
  assert.ok(built.zip.includes(Buffer.from(BUNDLE_KEY_STATEMENTS_PATH)));
  const applied = await postJob(agent, built.document);
  assert.equal(applied.status, "succeeded", applied.errorMessage);
  assert.deepEqual(store.read().core.revoked.map((entry) => entry.keyId), [coreOld.keyId]);
  assert.deepEqual(store.read().enterprise.trusted.map((entry) => entry.keyId), [enterpriseNext.keyId]);

  const oldBundle = buildOfflineBundle(
    Buffer.from(JSON.stringify(signOfflinePackage(corePayload({ version: "1.3.0" }), coreOld.privateKeyPem))),
    enterprisePackage,
  ).document;
  assert.ok(oldBundle);
  const revoked = await postJob(agent, oldBundle);
  assert.equal(revoked.errorCode, "KEY_REVOKED");
});

test("an uploaded package file can carry its own rollover statement", async () => {
  const current = keyPair();
  const next = keyPair();
  const agent = makeAgent({ core: keyringFromPublicKeys("core", [current.publicKeyPem]) });
  const forwarded: unknown[] = [];
  const service = createSystemUpdateService({
    deploymentMode: "self_hosted",
    currentVersion: "1.0.0",
    enterpriseInstalled: false,
    enterpriseVersion: "",
    coreFeedUrl: "",
    isolated: true,
    agent: {
      async start(document) {
        forwarded.push(document);
        return postJob(agent, document);
      },
      async get() {
        return null;
      },
    },
    isAdmin: async () => true,
  });
  const job = await service.apply("owner", {
    source: "file",
    document: {
      ...signOfflinePackage(corePayload(), next.privateKeyPem),
      keyStatements: [trustStatement("core", current, next)],
    },
  });
  assert.equal(job.status, "succeeded", job.errorMessage);
  assert.equal(Array.isArray((forwarded[0] as { keyStatements?: unknown }).keyStatements), true);
});

// ---------------------------------------------------------------------------
// API forwarding from feed.json
// ---------------------------------------------------------------------------

test("feed apply forwards feed key statements to the update agent", async () => {
  const current = keyPair();
  const next = keyPair();
  const statement = trustStatement("core", current, next);
  const signed = signOfflinePackage(corePayload({ version: "1.5.0" }), next.privateKeyPem);
  const raw = JSON.stringify(signed);
  const { createHash } = await import("node:crypto");
  const feed = {
    schema: "okkey.update-feed.v1",
    keyStatements: [statement],
    packages: [
      {
        component: "okkey",
        version: "1.5.0",
        fromVersion: "1.0.0",
        summary: "Core",
        releasedAt: "2026-12-22T00:00:00.000Z",
        packageUrl: "https://updates.example.test/okkey-1.5.0.okpkg",
        packageSha256: createHash("sha256").update(raw).digest("hex"),
      },
    ],
  };
  const agentRequests: unknown[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("http://agent.test")) {
      agentRequests.push(JSON.parse(String(init?.body ?? "null")));
      return new Response(
        JSON.stringify({
          job: { id: "11111111-1111-4111-8111-111111111111", status: "verifying", progress: 5, component: "okkey", fromVersion: "", toVersion: "" },
        }),
        { status: 202 },
      );
    }
    if (url.endsWith(".okpkg")) {
      return new Response(raw, { status: 200 });
    }
    return new Response(JSON.stringify(feed), { status: 200 });
  };
  const service = createSystemUpdateService({
    deploymentMode: "self_hosted",
    currentVersion: "1.0.0",
    enterpriseInstalled: false,
    enterpriseVersion: "",
    coreFeedUrl: "https://updates.example.test/feed.json",
    isolated: false,
    fetchImpl,
    agent: createHttpUpdateAgentClient({ baseUrl: "http://agent.test", token: "secret", fetchImpl }),
    isAdmin: async () => true,
  });
  await service.apply("owner", { source: "feed", component: "okkey" });
  const body = agentRequests[0] as { keyStatements?: unknown; payload?: unknown; signature?: unknown };
  assert.deepEqual(body.keyStatements, [statement]);
  assert.equal(body.signature, signed.signature);

  const agent = makeAgent({ core: keyringFromPublicKeys("core", [current.publicKeyPem]) });
  const job = await postJob(agent, body);
  assert.equal(job.status, "succeeded", job.errorMessage);
});

test("feeds without key statements send the package body unchanged", async () => {
  const key = keyPair();
  const signed = signOfflinePackage(corePayload(), key.privateKeyPem);
  const sent: unknown[] = [];
  const client = createHttpUpdateAgentClient({
    baseUrl: "http://agent.test",
    token: "secret",
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body ?? "null")));
      return new Response(
        JSON.stringify({ job: { id: "22222222-2222-4222-8222-222222222222", status: "verifying", progress: 5, component: "okkey", fromVersion: "", toVersion: "" } }),
        { status: 202 },
      );
    },
  });
  await client.start(signed);
  await client.start(signed, { keyStatements: [] });
  assert.deepEqual(sent, [JSON.parse(JSON.stringify(signed)), JSON.parse(JSON.stringify(signed))]);
});

// ---------------------------------------------------------------------------
// Admin CLI and wiring
// ---------------------------------------------------------------------------

test("key statement CLI signs, appends, fingerprints, and inspects statements", () => {
  const dir = tempDir();
  const current = keyPair();
  const next = keyPair();
  const nextFile = path.join(dir, "next.pub.pem");
  const currentFile = path.join(dir, "current.pub.pem");
  writeFileSync(nextFile, next.publicKeyPem);
  writeFileSync(currentFile, current.publicKeyPem);
  const out = path.join(dir, "key-statements.json");
  const output: string[] = [];
  const write = (text: string) => output.push(text);

  runKeyStatementCli(["fingerprint", "--public-key", nextFile], {}, write);
  assert.equal(output.pop()?.trim(), next.keyId);

  assert.throws(
    () => runKeyStatementCli(["trust", "--channel", "core", "--public-key", nextFile], {}, write),
    /OKKEY_UPDATE_KEY_STATEMENT_SIGNING_KEY/,
  );
  const signingEnv = { OKKEY_UPDATE_KEY_STATEMENT_SIGNING_KEY: current.privateKeyPem.replace(/\n/g, "\\n") };
  runKeyStatementCli(["trust", "--channel", "core", "--public-key", nextFile, "--out", out], signingEnv, write);
  const nextSigningEnv = { OKKEY_UPDATE_KEY_STATEMENT_SIGNING_KEY: next.privateKeyPem };
  runKeyStatementCli(
    ["revoke", "--channel", "core", "--key-id", current.keyId, "--reason", "rotated", "--out", out],
    nextSigningEnv,
    write,
  );
  const saved = JSON.parse(readFileSync(out, "utf8")) as SignedKeyStatement[];
  assert.deepEqual(saved.map((entry) => entry.statement.action), ["trust", "revoke"]);
  assert.deepEqual(saved.map((entry) => entry.signerKeyId), [current.keyId, next.keyId]);

  runKeyStatementCli(
    ["inspect", "--channel", "core", "--statements", out, "--trusted-public-key", currentFile],
    {},
    write,
  );
  const report = JSON.parse(output.pop() ?? "{}") as { outcomes: Array<{ status: string }>; after: string };
  assert.deepEqual(report.outcomes.map((outcome) => outcome.status), ["applied", "applied"]);
  assert.match(report.after, new RegExp(`trusted ${next.keyId.slice(0, 16)} \\(rollover\\); revoked ${current.keyId.slice(0, 16)}`));

  assert.throws(() => runKeyStatementCli(["trust", "--channel", "other"], signingEnv, write), /--channel/);
});

test("update-agent main wires multi-slot key sets and the persisted trust store", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const agentSrc = readFileSync(`${root}/src/update-agent/main.ts`, "utf8");
  assert.match(agentSrc, /resolveConfiguredKeyring\("core", process\.env\)/);
  assert.match(agentSrc, /resolveConfiguredKeyring\("enterprise", process\.env\)/);
  assert.match(agentSrc, /trustStore: fileTrustStore\(trustStatePath\)/);
  const compose = readFileSync(`${root}/../../deploy/docker/docker-compose.prod.yml`, "utf8");
  for (const name of [
    "OKKEY_UPDATE_TRUSTED_PUBLIC_KEY_2",
    "OKKEY_UPDATE_TRUSTED_PUBLIC_KEY_3",
    "OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY_2",
    "OKKEY_UPDATE_ENTERPRISE_TRUSTED_PUBLIC_KEY_3",
    "OKKEY_UPDATE_REVOKED_KEY_IDS",
    "OKKEY_UPDATE_ENTERPRISE_REVOKED_KEY_IDS",
    "OKKEY_UPDATE_TRUST_STATE_FILE",
  ]) {
    assert.match(compose, new RegExp(`${name}: \\$\\{${name}:-\\}`));
  }
});
