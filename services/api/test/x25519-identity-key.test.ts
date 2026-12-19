import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initSync } from "@okkey/crypto-wasm";
import { X25519IdentityKeyError, X25519IdentityKeyService } from "../src/account/x25519-identity-key.ts";
import {
  MLKEM768_DECAPSULATION_KEY_LEN,
  MLDSA65_SEED_LEN,
  buildX25519IdentityAttestationMessage,
  decryptUserIdentityFromEncryptedBlob,
  ed25519Keypair,
  ed25519Sign,
  prepareX25519IdentityUpgrade,
  verifyX25519IdentityAttestation,
  x25519Keypair,
} from "../../../packages/crypto/dist/index.js";

const cryptoDist = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/crypto/dist");
initSync(readFileSync(join(cryptoDist, "okkey_crypto_engine_bg.wasm")));

function ed25519Pair() {
  const raw = ed25519Keypair();
  return { secret: raw.slice(0, 32), publicKey: raw.slice(32, 64) };
}

test("unit: identity bundle v2 upgrades to v3 with dedicated X25519", async () => {
  const ed = ed25519Pair();
  const vaultKey = new Uint8Array(32).fill(11);
  const prepared = await prepareX25519IdentityUpgrade({
    vaultKey,
    userId: "1000000000000000001",
    ed25519SecretKey: ed.secret,
    mlkem768DecapsulationKey: new Uint8Array(MLKEM768_DECAPSULATION_KEY_LEN).fill(5),
    mldsa65Seed: new Uint8Array(MLDSA65_SEED_LEN).fill(7),
  });
  assert.equal(prepared.publicKey.length, 32);
  assert.equal(prepared.publicKeySignature.length, 64);
  assert.equal(prepared.encryptedPrivateKey.meta?.identity, "ed25519_mlkem768_mldsa65_x25519_v3");
  assert.equal(prepared.encryptedPrivateKey.meta?.bundle_version, 4);

  const decoded = await decryptUserIdentityFromEncryptedBlob(
    vaultKey,
    prepared.encryptedPrivateKey.payload,
  );
  assert.ok(decoded.x25519SecretKey);
  assert.equal(decoded.x25519SecretKey!.length, 32);
  assert.ok(
    verifyX25519IdentityAttestation({
      userId: "1000000000000000001",
      ed25519PublicKey: ed.publicKey,
      x25519PublicKey: prepared.publicKey,
      signature: prepared.publicKeySignature,
    }),
  );
});

test("unit: X25519 attestation rejects wrong userId", () => {
  const ed = ed25519Pair();
  const x = x25519Keypair();
  const xPk = x.slice(32, 64);
  const message = buildX25519IdentityAttestationMessage({
    userId: "1000000000000000001",
    x25519PublicKey: xPk,
  });
  const signature = ed25519Sign(ed.secret, message);
  assert.equal(
    verifyX25519IdentityAttestation({
      userId: "1000000000000000002",
      ed25519PublicKey: ed.publicKey,
      x25519PublicKey: xPk,
      signature,
    }),
    false,
  );
});

test("identity X25519 key upload accepts an Ed25519-authenticated bundle and rejects a different key", async () => {
  const ed = ed25519Pair();
  const vaultKey = new Uint8Array(32).fill(12);
  let storedKey: string | null = null;
  const users = {
    async findById() {
      return {
        id: "1000000000000000001",
        email: "x25519@okkey.local",
        publicKey: Buffer.from(ed.publicKey).toString("base64"),
        publicPqKey: Buffer.alloc(1184, 3).toString("base64"),
        publicMldsaKey: Buffer.alloc(1952, 4).toString("base64"),
        publicX25519Key: storedKey,
        locale: "en",
        createdAt: "",
        updatedAt: "",
      };
    },
    async setX25519IdentityKey(
      _userId: string,
      input: { publicX25519Key: string; publicX25519KeySignature: string; encryptedPrivateKey: Uint8Array },
    ) {
      if (storedKey && storedKey !== input.publicX25519Key) {
        return "conflict" as const;
      }
      storedKey = input.publicX25519Key;
      return "stored" as const;
    },
  };
  const prepared = await prepareX25519IdentityUpgrade({
    vaultKey,
    userId: "1000000000000000001",
    ed25519SecretKey: ed.secret,
    mlkem768DecapsulationKey: new Uint8Array(MLKEM768_DECAPSULATION_KEY_LEN).fill(9),
    mldsa65Seed: new Uint8Array(MLDSA65_SEED_LEN).fill(8),
  });
  const service = new X25519IdentityKeyService(users);
  const stored = await service.upload({
    userId: "1000000000000000001",
    publicKeyBase64: Buffer.from(prepared.publicKey).toString("base64"),
    publicKeySignatureBase64: Buffer.from(prepared.publicKeySignature).toString("base64"),
    encryptedPrivateKey: prepared.encryptedPrivateKey,
    signatureBase64: Buffer.from(prepared.signature).toString("base64"),
  });
  assert.equal(stored.status, "stored");

  const other = await prepareX25519IdentityUpgrade({
    vaultKey,
    userId: "1000000000000000001",
    ed25519SecretKey: ed.secret,
    mlkem768DecapsulationKey: new Uint8Array(MLKEM768_DECAPSULATION_KEY_LEN).fill(9),
    mldsa65Seed: new Uint8Array(MLDSA65_SEED_LEN).fill(8),
  });
  await assert.rejects(
    () =>
      service.upload({
        userId: "1000000000000000001",
        publicKeyBase64: Buffer.from(other.publicKey).toString("base64"),
        publicKeySignatureBase64: Buffer.from(other.publicKeySignature).toString("base64"),
        encryptedPrivateKey: other.encryptedPrivateKey,
        signatureBase64: Buffer.from(other.signature).toString("base64"),
      }),
    (error: unknown) =>
      error instanceof X25519IdentityKeyError && error.code === "X25519_KEY_CONFLICT",
  );
});

test("identity X25519 key upload rejects a signature for a different userId", async () => {
  const ed = ed25519Pair();
  const vaultKey = new Uint8Array(32).fill(13);
  const users = {
    async findById() {
      return {
        id: "1000000000000000001",
        email: "x25519@okkey.local",
        publicKey: Buffer.from(ed.publicKey).toString("base64"),
        publicPqKey: Buffer.alloc(1184, 3).toString("base64"),
        locale: "en",
        createdAt: "",
        updatedAt: "",
      };
    },
    async setX25519IdentityKey() {
      return "stored" as const;
    },
  };
  const prepared = await prepareX25519IdentityUpgrade({
    vaultKey,
    userId: "1000000000000000002",
    ed25519SecretKey: ed.secret,
    mlkem768DecapsulationKey: new Uint8Array(MLKEM768_DECAPSULATION_KEY_LEN).fill(2),
    mldsa65Seed: new Uint8Array(MLDSA65_SEED_LEN).fill(3),
  });
  const service = new X25519IdentityKeyService(users);
  await assert.rejects(
    () =>
      service.upload({
        userId: "1000000000000000001",
        publicKeyBase64: Buffer.from(prepared.publicKey).toString("base64"),
        publicKeySignatureBase64: Buffer.from(prepared.publicKeySignature).toString("base64"),
        encryptedPrivateKey: prepared.encryptedPrivateKey,
        signatureBase64: Buffer.from(prepared.signature).toString("base64"),
      }),
    (error: unknown) =>
      error instanceof X25519IdentityKeyError && error.code === "X25519_KEY_INVALID",
  );
});
