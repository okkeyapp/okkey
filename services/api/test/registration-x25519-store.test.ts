import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initSync } from "@okkey/crypto-wasm";
import {
  buildX25519IdentityAttestationMessage,
  ed25519Keypair,
  ed25519Sign,
  x25519Keypair,
} from "../../../packages/crypto/dist/index.js";
import { generateEntityId } from "../src/entity-id.ts";
import { RegistrationError, RegistrationService } from "../src/registration/service.ts";

const cryptoDist = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/crypto/dist");
initSync(readFileSync(join(cryptoDist, "okkey_crypto_engine_bg.wasm")));

function edPair() {
  const raw = ed25519Keypair();
  return { secret: raw.slice(0, 32), publicKey: raw.slice(32, 64) };
}

/**
 * Exercise the private verification helper via a thin subclass so we can assert
 * store-vs-skip without standing up Postgres for every case.
 */
class RegistrationX25519Harness extends RegistrationService {
  exposeResolve(input: {
    userId: string;
    userPublicKey: string;
    userPublicX25519Key?: string | null;
    userPublicX25519KeySignature?: string | null;
  }) {
    return (
      this as unknown as {
        resolveVerifiedX25519ForRegistration: (i: typeof input) => {
          publicKey: string;
          signature: string;
        } | null;
      }
    ).resolveVerifiedX25519ForRegistration(input);
  }

  exposeUserId(input: {
    userPublicX25519KeySignature?: string | null;
    requestedUserId?: string | null;
  }) {
    return (
      this as unknown as {
        resolveRegistrationUserId: (i: {
          userPublicX25519KeySignature?: string | null;
          requestedUserId?: string | null;
        }) => string;
      }
    ).resolveRegistrationUserId(input);
  }
}

function harness() {
  return new RegistrationX25519Harness({
    config: {} as never,
    authService: {} as never,
    users: {} as never,
    postgres: {} as never,
    redis: {} as never,
    sessionService: {} as never,
  });
}

test("registration stores X25519 only when attestation verifies for the user id", () => {
  const ed = edPair();
  const x = x25519Keypair();
  const xPk = x.slice(32, 64);
  const userId = generateEntityId();
  const signature = ed25519Sign(
    ed.secret,
    buildX25519IdentityAttestationMessage({ userId, x25519PublicKey: xPk }),
  );
  const svc = harness();
  const stored = svc.exposeResolve({
    userId,
    userPublicKey: Buffer.from(ed.publicKey).toString("base64"),
    userPublicX25519Key: Buffer.from(xPk).toString("base64"),
    userPublicX25519KeySignature: Buffer.from(signature).toString("base64"),
  });
  assert.ok(stored);
  assert.equal(stored.publicKey, Buffer.from(xPk).toString("base64"));
});

test("registration does not store X25519 when signature is omitted", () => {
  const ed = edPair();
  const x = x25519Keypair();
  const xPk = x.slice(32, 64);
  const svc = harness();
  const stored = svc.exposeResolve({
    userId: generateEntityId(),
    userPublicKey: Buffer.from(ed.publicKey).toString("base64"),
    userPublicX25519Key: Buffer.from(xPk).toString("base64"),
    userPublicX25519KeySignature: null,
  });
  assert.equal(stored, null);
});

test("registration rejects an invalid X25519 attestation at complete", () => {
  const ed = edPair();
  const other = edPair();
  const x = x25519Keypair();
  const xPk = x.slice(32, 64);
  const userId = generateEntityId();
  const badSig = ed25519Sign(
    other.secret,
    buildX25519IdentityAttestationMessage({ userId, x25519PublicKey: xPk }),
  );
  const svc = harness();
  assert.throws(
    () =>
      svc.exposeResolve({
        userId,
        userPublicKey: Buffer.from(ed.publicKey).toString("base64"),
        userPublicX25519Key: Buffer.from(xPk).toString("base64"),
        userPublicX25519KeySignature: Buffer.from(badSig).toString("base64"),
      }),
    (error: unknown) =>
      error instanceof RegistrationError && error.code === "CRYPTO_PAYLOAD_INVALID",
  );
});

test("registration uses client user_id when an X25519 signature is present", () => {
  const svc = harness();
  const userId = generateEntityId();
  const resolved = svc.exposeUserId({
    userPublicX25519KeySignature: Buffer.alloc(64, 1).toString("base64"),
    requestedUserId: userId,
  });
  assert.equal(resolved, userId);
});

test("registration allocates a server user_id when no X25519 signature is present", () => {
  const svc = harness();
  const resolved = svc.exposeUserId({
    userPublicX25519KeySignature: null,
    requestedUserId: generateEntityId(),
  });
  assert.ok(resolved);
  assert.notEqual(resolved, "");
});
