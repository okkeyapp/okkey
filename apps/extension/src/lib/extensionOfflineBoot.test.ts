import assert from "node:assert/strict";
import { test } from "node:test";

import {
  extensionVaultCacheIsUsable,
  resolveExtensionTrustErrorBoot,
  shouldPollExtensionTrustRecovery,
} from "./extensionOfflineBoot.ts";

test("resolveExtensionTrustErrorBoot shows lock when encrypted vault cache is present", () => {
  assert.equal(resolveExtensionTrustErrorBoot({ hasLocalVaultCache: true }), "unlock");
});

test("resolveExtensionTrustErrorBoot shows sign-in when no vault cache exists", () => {
  assert.equal(resolveExtensionTrustErrorBoot({ hasLocalVaultCache: false }), "sign-in");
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

test("shouldPollExtensionTrustRecovery only while unlock/vault after offline trust error", () => {
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "error" }),
    true,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "vault", trustStatus: "error" }),
    true,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "trusted" }),
    false,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "pending", trustStatus: "error" }),
    false,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "error", trustStatus: "error" }),
    false,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "server", trustStatus: "error" }),
    false,
  );
});

test("popup boot: server unreachable with cache → lock; recovery stops polling once trusted", () => {
  const cachePresent = extensionVaultCacheIsUsable({
    encrypted_private_key: { payload: "local-ciphertext" },
  });
  assert.equal(resolveExtensionTrustErrorBoot({ hasLocalVaultCache: cachePresent }), "unlock");
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "error" }),
    true,
  );
  // Server reachable again — normal trusted session flow; stop offline recovery polls.
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "trusted" }),
    false,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "vault", trustStatus: "trusted" }),
    false,
  );
});

test("popup boot: server unreachable without cache → sign-in (wiped / signed-out)", () => {
  assert.equal(extensionVaultCacheIsUsable(null), false);
  assert.equal(resolveExtensionTrustErrorBoot({ hasLocalVaultCache: false }), "sign-in");
});
