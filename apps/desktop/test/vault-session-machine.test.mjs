import assert from "node:assert/strict";
import test from "node:test";

import {
  createVaultSessionState,
  findSecretsInNetworkCalls,
  networkCallsForUnlockedSession,
  reduceVaultSession,
  wipeSecret,
} from "../src/vaultSessionMachine.mjs";

test("login → unlock → lock clears keys and keeps session", () => {
  let state = createVaultSessionState();
  assert.equal(state.phase, "logged_out");

  state = reduceVaultSession(state, {
    type: "login",
    accessToken: "access-token",
    userId: "user-1",
  });
  assert.equal(state.phase, "locked");
  assert.equal(state.accessToken, "access-token");
  assert.equal(state.vaultKey, null);

  const vaultKey = new Uint8Array([1, 2, 3, 4]);
  const passwordShareC = new Uint8Array([9, 8, 7, 6]);
  state = reduceVaultSession(state, {
    type: "unlock",
    vaultKey,
    passwordShareC,
  });
  assert.equal(state.phase, "unlocked");
  assert.equal(state.vaultKey, vaultKey);
  assert.equal(state.passwordShareC, passwordShareC);

  state = reduceVaultSession(state, { type: "lock" });
  assert.equal(state.phase, "locked");
  assert.equal(state.accessToken, "access-token");
  assert.equal(state.vaultKey, null);
  assert.equal(state.passwordShareC, null);
  // Previous secret buffers are zeroized in place.
  assert.deepEqual(vaultKey, new Uint8Array(4));
  assert.deepEqual(passwordShareC, new Uint8Array(4));
});

test("logout clears session and secrets", () => {
  let state = reduceVaultSession(createVaultSessionState(), {
    type: "login",
    accessToken: "t",
    userId: "u",
  });
  const vaultKey = new Uint8Array([5, 5, 5, 5]);
  const passwordShareC = new Uint8Array([6, 6, 6, 6]);
  state = reduceVaultSession(state, { type: "unlock", vaultKey, passwordShareC });
  state = reduceVaultSession(state, { type: "logout" });
  assert.deepEqual(state, createVaultSessionState());
  assert.deepEqual(vaultKey, new Uint8Array(4));
  assert.deepEqual(passwordShareC, new Uint8Array(4));
});

test("unlock without login is rejected and wipes provided secrets", () => {
  const vaultKey = new Uint8Array([1, 1, 1, 1]);
  const passwordShareC = new Uint8Array([2, 2, 2, 2]);
  const state = reduceVaultSession(createVaultSessionState(), {
    type: "unlock",
    vaultKey,
    passwordShareC,
  });
  assert.equal(state.phase, "logged_out");
  assert.deepEqual(vaultKey, new Uint8Array(4));
  assert.deepEqual(passwordShareC, new Uint8Array(4));
});

test("network helpers never include master password or raw keys", () => {
  const masterPassword = "super-secret-master-password";
  const vaultKey = crypto.getRandomValues(new Uint8Array(32));
  const passwordShareC = crypto.getRandomValues(new Uint8Array(32));

  let state = reduceVaultSession(createVaultSessionState(), {
    type: "login",
    accessToken: "bearer-token",
    userId: "user-1",
  });
  state = reduceVaultSession(state, { type: "unlock", vaultKey, passwordShareC });

  const calls = networkCallsForUnlockedSession(state, {
    deviceFingerprint: "desktop_app-desktop-linux-6.1",
    attestation: {
      purpose: "account.vault_unlock",
      signature: "not-a-secret",
    },
  });

  const hits = findSecretsInNetworkCalls(calls, {
    masterPassword,
    vaultKey,
    passwordShareC,
  });
  assert.deepEqual(hits, []);

  for (const call of calls) {
    const body = JSON.stringify(call.body ?? {});
    assert.equal(body.includes(masterPassword), false);
    assert.equal(body.includes("vault_key"), false);
    assert.equal(body.includes("password_share"), false);
  }
});

test("wipeSecret clears buffers", () => {
  const bytes = new Uint8Array([7, 8, 9]);
  wipeSecret(bytes);
  assert.deepEqual(bytes, new Uint8Array([0, 0, 0]));
  wipeSecret(null);
});
