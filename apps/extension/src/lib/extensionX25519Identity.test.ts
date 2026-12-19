/**
 * Extension unlock must publish the dedicated X25519 identity key the same way
 * as web (`POST /account/identity/x25519-key` via CoreApiClient.uploadX25519IdentityKey).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("extensionUnlock wires uploadX25519IdentityKey through ensureX25519IdentityOnUnlock", () => {
  const source = readFileSync(join(root, "lib/extensionUnlock.ts"), "utf8");
  assert.match(source, /ensureX25519IdentityOnUnlock/);
  assert.match(source, /uploadX25519IdentityKey/);
  assert.match(source, /export async function upgradeExtensionX25519Identity/);
});

test("PopupApp publishes X25519 after ML-DSA on unlock and session restore", () => {
  const source = readFileSync(join(root, "entrypoints/popup/PopupApp.tsx"), "utf8");
  assert.match(source, /upgradeExtensionX25519Identity/);
  const calls = source.match(/upgradeExtensionX25519Identity\(/g) ?? [];
  assert.ok(calls.length >= 2, "expected X25519 publish on unlock and session restore");
});
