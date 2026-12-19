import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import { initSync } from "@okkey/crypto-wasm";
import {
  PER_USER_ECC_MODE,
  PER_USER_X25519_ECC_MODE,
  WORKSPACE_KEY_WRAP_ECC_MODE,
  WORKSPACE_KEY_WRAP_X25519_ECC_MODE,
  buildX25519IdentityAttestationMessage,
  ed25519Keypair,
  ed25519Sign,
  generatePQKeys,
  generateSharedVaultKey,
  generateWorkspaceKey,
  unwrapVaultKeyForSelf,
  unwrapWorkspaceKeyForSelf,
  wrapVaultKeyForRecipient,
  wrapWorkspaceKeyForMember,
  x25519Keypair,
} from "@okkey/crypto";

import {
  upgradeVaultKeyWrapToX25519IfNeeded,
  upgradeWorkspaceKeyWrapToX25519IfNeeded,
} from "../dist/x25519-wrap-upgrade.js";

const cryptoDist = join(dirname(fileURLToPath(import.meta.url)), "../../crypto/dist");
initSync(readFileSync(join(cryptoDist, "okkey_crypto_engine_bg.wasm")));

function edPair() {
  const raw = ed25519Keypair();
  return { secret: raw.slice(0, 32), publicKey: raw.slice(32, 64) };
}

describe("x25519 wrap upgrade", () => {
  it("rewraps a legacy vault key wrap to per_user_x25519_v1 and keeps the old wrap readable", async () => {
    const vaultKey = await generateSharedVaultKey();
    const ed = edPair();
    const x = x25519Keypair();
    const xSk = x.slice(0, 32);
    const xPk = x.slice(32, 64);
    const userId = "1000000000000000001";
    const attestation = ed25519Sign(
      ed.secret,
      buildX25519IdentityAttestationMessage({ userId, x25519PublicKey: xPk }),
    );
    const pq = generatePQKeys();
    const legacy = await wrapVaultKeyForRecipient({
      vaultKey,
      recipientUserId: userId,
      senderPrivateKey: ed.secret,
      recipientPublicKey: ed.publicKey,
      recipientPqPublicKey: pq.slice(2400),
    });
    assert.equal(legacy.meta?.ecc_mode, PER_USER_ECC_MODE);

    const stillReadable = await unwrapVaultKeyForSelf({
      encryptedVaultKey: legacy,
      recipientPrivateKey: ed.secret,
      recipientPqPrivateKey: pq.slice(0, 2400),
    });
    assert.deepEqual(stillReadable, vaultKey);

    let saved: typeof legacy | null = null;
    const upgraded = await upgradeVaultKeyWrapToX25519IfNeeded({
      encryptedVaultKey: legacy,
      vaultKeyPlaintext: vaultKey,
      identity: { ed25519SecretKey: ed.secret, x25519SecretKey: xSk },
      pubs: {
        userId,
        publicKey: Buffer.from(ed.publicKey).toString("base64"),
        publicPqKey: Buffer.from(pq.slice(2400)).toString("base64"),
        publicX25519Key: Buffer.from(xPk).toString("base64"),
        publicX25519KeySignature: Buffer.from(attestation).toString("base64"),
      },
      replace: async (next) => {
        saved = next;
      },
    });
    assert.equal(upgraded, true);
    assert.ok(saved);
    assert.equal(saved!.meta?.ecc_mode, PER_USER_X25519_ECC_MODE);

    const fromUpgraded = await unwrapVaultKeyForSelf({
      encryptedVaultKey: saved!,
      recipientPrivateKey: ed.secret,
      recipientPqPrivateKey: pq.slice(0, 2400),
      recipientX25519PrivateKey: xSk,
    });
    assert.deepEqual(fromUpgraded, vaultKey);
  });

  it("rewraps a legacy workspace key wrap to per_user_x25519_v1", async () => {
    const workspaceKey = await generateWorkspaceKey();
    const ed = edPair();
    const x = x25519Keypair();
    const xSk = x.slice(0, 32);
    const xPk = x.slice(32, 64);
    const userId = "1000000000000000002";
    const attestation = ed25519Sign(
      ed.secret,
      buildX25519IdentityAttestationMessage({ userId, x25519PublicKey: xPk }),
    );
    const pq = generatePQKeys();
    const legacy = await wrapWorkspaceKeyForMember({
      workspaceKey,
      keyVersion: 1,
      recipientUserId: userId,
      recipientPublicKey: ed.publicKey,
      recipientPqPublicKey: pq.slice(2400),
    });
    assert.equal(legacy.meta?.ecc_mode, WORKSPACE_KEY_WRAP_ECC_MODE);

    const stillReadable = await unwrapWorkspaceKeyForSelf({
      encryptedWorkspaceKey: legacy,
      recipientPrivateKey: ed.secret,
      recipientPqPrivateKey: pq.slice(0, 2400),
    });
    assert.deepEqual(stillReadable, workspaceKey);

    let saved: typeof legacy | null = null;
    const upgraded = await upgradeWorkspaceKeyWrapToX25519IfNeeded({
      encryptedWorkspaceKey: legacy,
      workspaceKeyPlaintext: workspaceKey,
      keyVersion: 1,
      identity: { ed25519SecretKey: ed.secret, x25519SecretKey: xSk },
      pubs: {
        userId,
        publicKey: Buffer.from(ed.publicKey).toString("base64"),
        publicPqKey: Buffer.from(pq.slice(2400)).toString("base64"),
        publicX25519Key: Buffer.from(xPk).toString("base64"),
        publicX25519KeySignature: Buffer.from(attestation).toString("base64"),
      },
      replace: async (next) => {
        saved = next;
      },
    });
    assert.equal(upgraded, true);
    assert.ok(saved);
    assert.equal(saved!.meta?.ecc_mode, WORKSPACE_KEY_WRAP_X25519_ECC_MODE);
  });

  it("skips upgrade when verified X25519 pubs are missing", async () => {
    const vaultKey = await generateSharedVaultKey();
    const ed = edPair();
    const pq = generatePQKeys();
    const legacy = await wrapVaultKeyForRecipient({
      vaultKey,
      recipientUserId: "1",
      senderPrivateKey: ed.secret,
      recipientPublicKey: ed.publicKey,
      recipientPqPublicKey: pq.slice(2400),
    });
    let called = false;
    const upgraded = await upgradeVaultKeyWrapToX25519IfNeeded({
      encryptedVaultKey: legacy,
      vaultKeyPlaintext: vaultKey,
      identity: { ed25519SecretKey: ed.secret, x25519SecretKey: new Uint8Array(32).fill(9) },
      pubs: null,
      replace: async () => {
        called = true;
      },
    });
    assert.equal(upgraded, false);
    assert.equal(called, false);
  });
});
