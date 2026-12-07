import test from "node:test";
import assert from "node:assert/strict";
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { SystemUpdateError } from "../src/system-updates/errors.ts";
import {
  generateUpdateKeyPair,
  normalizePublicKey,
  signOfflinePackage,
  verifyOfflinePackage,
  type OfflinePackagePayload,
} from "../src/system-updates/package-format.ts";
import {
  assertDefaultTrustedCorePublicKey,
  DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY,
  DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY_SHA256,
  fingerprintPublicKeyPem,
  resolveTrustedCorePublicKey,
} from "../src/system-updates/trusted-key.ts";

const OFFICIAL_SPKI_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAqBKuIozSfnoC1M9L/9B0f6zr22nlANnFAyhPIZMZYQ4=
-----END PUBLIC KEY-----
`;

const corePayload = (): OfflinePackagePayload => ({
  format: "okkey-offline-package",
  formatVersion: 1,
  component: "okkey",
  version: "1.1.0",
  fromVersion: "1.0.0",
  summary: "Trusted key tests",
  releasedAt: "2026-12-06T00:00:00.000Z",
  imageTag: "1.1.0",
  images: {
    api: "ghcr.io/okkeyapp/api:1.1.0",
    web: "ghcr.io/okkeyapp/web:1.1.0",
    worker: "ghcr.io/okkeyapp/worker:1.1.0",
  },
});

test("resolveTrustedCorePublicKey uses the built-in default when env is empty or unset", () => {
  const expected = normalizePublicKey(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY);
  assert.equal(resolveTrustedCorePublicKey(undefined), expected);
  assert.equal(resolveTrustedCorePublicKey(""), expected);
  assert.equal(resolveTrustedCorePublicKey("   "), expected);
  assert.equal(resolveTrustedCorePublicKey("\n\t"), expected);
});

test("resolveTrustedCorePublicKey prefers a non-empty env override", () => {
  const override = generateUpdateKeyPair().publicKeyPem;
  assert.equal(resolveTrustedCorePublicKey(override), normalizePublicKey(override));
  assert.notEqual(
    resolveTrustedCorePublicKey(override),
    normalizePublicKey(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY),
  );
});

test("API config and update-agent main resolve the trusted core key through the same helper", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const configSrc = readFileSync(`${root}/src/config.ts`, "utf8");
  const agentSrc = readFileSync(`${root}/src/update-agent/main.ts`, "utf8");
  assert.match(configSrc, /resolveTrustedCorePublicKey/);
  assert.match(configSrc, /updateTrustedPublicKey:\s*resolveTrustedCorePublicKey/);
  assert.match(agentSrc, /resolveTrustedCorePublicKey/);
  assert.match(agentSrc, /CORE_UPDATE_TRUSTED_PUBLIC_KEY_ENV/);
});

test("a package signed with a runtime key that is not the default is rejected", () => {
  const foreign = generateUpdateKeyPair();
  const signed = signOfflinePackage(corePayload(), foreign.privateKeyPem);
  assert.throws(
    () => verifyOfflinePackage(signed, resolveTrustedCorePublicKey("")),
    (error: unknown) => {
      assert.ok(error instanceof SystemUpdateError);
      assert.equal(error.code, "SIGNATURE_INVALID");
      return true;
    },
  );
  // Control: the same package verifies with its own public key.
  verifyOfflinePackage(signed, foreign.publicKeyPem);
});

test("SIGNATURE_MISSING and PACKAGE_INVALID stay unchanged with the default key", () => {
  const trusted = resolveTrustedCorePublicKey("");
  assert.throws(
    () => verifyOfflinePackage({ payload: corePayload() }, trusted),
    (error: unknown) => {
      assert.ok(error instanceof SystemUpdateError);
      assert.equal(error.code, "SIGNATURE_MISSING");
      return true;
    },
  );
  assert.throws(
    () => verifyOfflinePackage("not-an-object", trusted),
    (error: unknown) => {
      assert.ok(error instanceof SystemUpdateError);
      assert.equal(error.code, "PACKAGE_INVALID");
      return true;
    },
  );
});

test("embedded default parses as Ed25519 SPKI and matches the official fingerprint", () => {
  assertDefaultTrustedCorePublicKey();
  const key = createPublicKey(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY);
  assert.equal(key.asymmetricKeyType, "ed25519");
  assert.equal(
    fingerprintPublicKeyPem(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY),
    DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY_SHA256,
  );
  assert.equal(fingerprintPublicKeyPem(OFFICIAL_SPKI_PEM), DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY_SHA256);
  assert.equal(
    normalizePublicKey(DEFAULT_CORE_UPDATE_TRUSTED_PUBLIC_KEY),
    normalizePublicKey(OFFICIAL_SPKI_PEM),
  );
});
