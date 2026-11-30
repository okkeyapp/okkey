/**
 * @vitest-environment jsdom
 *
 * Popup boot routing for offline unlock (TSK-421 follow-up).
 * Pure helpers — kept next to PopupApp so unlock-ui CI covers the gate.
 */
import { describe, expect, it } from "vitest";

import {
  extensionVaultCacheIsUsable,
  resolveExtensionTrustErrorBoot,
  shouldPollExtensionTrustRecovery,
} from "../../lib/extensionOfflineBoot";

describe("popup boot when server is unreachable", () => {
  it("shows the lock screen when an encrypted vault cache is present", () => {
    expect(
      extensionVaultCacheIsUsable({
        encrypted_private_key: { payload: "ciphertext" },
      }),
    ).toBe(true);
    expect(resolveExtensionTrustErrorBoot({ hasLocalVaultCache: true })).toBe("unlock");
  });

  it("shows sign-in when no encrypted vault cache exists", () => {
    expect(extensionVaultCacheIsUsable(null)).toBe(false);
    expect(resolveExtensionTrustErrorBoot({ hasLocalVaultCache: false })).toBe("sign-in");
  });

  it("polls trust recovery on unlock/vault until the server is reachable again", () => {
    expect(shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "error" })).toBe(
      true,
    );
    expect(shouldPollExtensionTrustRecovery({ screen: "vault", trustStatus: "error" })).toBe(true);
    expect(shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "trusted" })).toBe(
      false,
    );
  });
});
