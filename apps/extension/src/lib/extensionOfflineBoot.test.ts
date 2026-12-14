import assert from "node:assert/strict";
import { test } from "node:test";

import {
  extensionVaultCacheIsUsable,
  resolveExtensionBlockedOrRejectedScreen,
  resolveExtensionTrustErrorBoot,
  shouldPollExtensionTrustRecovery,
  shouldReloadVaultAfterTrustRecovery,
} from "./extensionOfflineBoot.ts";

test("resolveExtensionTrustErrorBoot shows lock when unreachable and cache present", () => {
  assert.equal(
    resolveExtensionTrustErrorBoot({ hasLocalVaultCache: true, serverUnreachable: true }),
    "unlock",
  );
});

test("resolveExtensionTrustErrorBoot shows sign-in when unreachable without cache", () => {
  assert.equal(
    resolveExtensionTrustErrorBoot({ hasLocalVaultCache: false, serverUnreachable: true }),
    "sign-in",
  );
});

test("resolveExtensionTrustErrorBoot keeps error UI when server answered (not unreachable)", () => {
  assert.equal(
    resolveExtensionTrustErrorBoot({ hasLocalVaultCache: true, serverUnreachable: false }),
    "error",
  );
  assert.equal(
    resolveExtensionTrustErrorBoot({ hasLocalVaultCache: false, serverUnreachable: false }),
    "error",
  );
});

test("extensionVaultCacheIsUsable requires a non-empty encrypted identity payload", () => {
  assert.equal(extensionVaultCacheIsUsable(null), false);
  assert.equal(extensionVaultCacheIsUsable({}), false);
  assert.equal(extensionVaultCacheIsUsable({ encrypted_private_key: null }), false);
  assert.equal(extensionVaultCacheIsUsable({ encrypted_private_key: {} }), false);
  assert.equal(
    extensionVaultCacheIsUsable({ encrypted_private_key: { payload: "   " } }),
    false,
  );
  assert.equal(
    extensionVaultCacheIsUsable({ encrypted_private_key: { payload: "ciphertext" } }),
    true,
  );
});

test("shouldPollExtensionTrustRecovery only while unlock/vault after unreachable trust error", () => {
  assert.equal(
    shouldPollExtensionTrustRecovery({
      screen: "unlock",
      trustStatus: "error",
      serverUnreachable: true,
    }),
    true,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({
      screen: "vault",
      trustStatus: "error",
      serverUnreachable: true,
    }),
    true,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({
      screen: "unlock",
      trustStatus: "error",
      serverUnreachable: false,
    }),
    false,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "trusted" }),
    false,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({
      screen: "pending",
      trustStatus: "error",
      serverUnreachable: true,
    }),
    false,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({
      screen: "error",
      trustStatus: "error",
      serverUnreachable: false,
    }),
    false,
  );
});

test("popup boot: server unreachable with cache → lock; recovery stops once trusted", () => {
  const cachePresent = extensionVaultCacheIsUsable({
    encrypted_private_key: { payload: "local-ciphertext" },
  });
  assert.equal(
    resolveExtensionTrustErrorBoot({
      hasLocalVaultCache: cachePresent,
      serverUnreachable: true,
    }),
    "unlock",
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({
      screen: "unlock",
      trustStatus: "error",
      serverUnreachable: true,
    }),
    true,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "trusted" }),
    false,
  );
});

test("popup boot: revoked/forbidden server answers never open offline unlock", () => {
  // Even with a local cache, non-unreachable trust errors stay on the error path.
  assert.equal(
    resolveExtensionTrustErrorBoot({ hasLocalVaultCache: true, serverUnreachable: false }),
    "error",
  );
});

test("shouldReloadVaultAfterTrustRecovery remounts vault data when already unlocked", () => {
  assert.equal(
    shouldReloadVaultAfterTrustRecovery({ nextTrustStatus: "trusted", hasUnlockSecrets: true }),
    true,
  );
  assert.equal(
    shouldReloadVaultAfterTrustRecovery({ nextTrustStatus: "trusted", hasUnlockSecrets: false }),
    false,
  );
  assert.equal(
    shouldReloadVaultAfterTrustRecovery({ nextTrustStatus: "error", hasUnlockSecrets: true }),
    false,
  );
  assert.equal(
    shouldReloadVaultAfterTrustRecovery({ nextTrustStatus: "pending", hasUnlockSecrets: true }),
    false,
  );
});

test("resolveExtensionBlockedOrRejectedScreen keeps blocked and rejected screens", () => {
  assert.equal(resolveExtensionBlockedOrRejectedScreen("blocked"), "blocked");
  assert.equal(resolveExtensionBlockedOrRejectedScreen("rejected"), "rejected");
  assert.equal(resolveExtensionBlockedOrRejectedScreen("trusted"), null);
  assert.equal(resolveExtensionBlockedOrRejectedScreen("pending"), null);
  assert.equal(resolveExtensionBlockedOrRejectedScreen("error"), null);
});
