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
  shouldReloadVaultAfterTrustRecovery,
} from "../../lib/extensionOfflineBoot";
import {
  EXTENSION_NO_SERVER_CONNECTION_I18N_KEY,
  formatExtensionPopupError,
} from "../../lib/apiErrors";
import {
  extensionOfflineVaultUiSnapshotIsUsable,
  resolveExtensionOfflineVaultHeader,
  shouldShowExtensionOfflineCachedBanner,
} from "../../lib/extensionOfflineVaultUi";

describe("popup boot when server is unreachable", () => {
  it("shows the lock screen when an encrypted vault cache is present", () => {
    expect(
      extensionVaultCacheIsUsable({
        encrypted_private_key: { payload: "ciphertext" },
      }),
    ).toBe(true);
    expect(
      resolveExtensionTrustErrorBoot({
        hasLocalVaultCache: true,
        serverUnreachable: true,
      }),
    ).toBe("unlock");
  });

  it("shows sign-in when no encrypted vault cache exists", () => {
    expect(extensionVaultCacheIsUsable(null)).toBe(false);
    expect(
      resolveExtensionTrustErrorBoot({
        hasLocalVaultCache: false,
        serverUnreachable: true,
      }),
    ).toBe("sign-in");
  });

  it("does not fail open to offline unlock for non-unreachable trust errors", () => {
    expect(
      resolveExtensionTrustErrorBoot({
        hasLocalVaultCache: true,
        serverUnreachable: false,
      }),
    ).toBe("error");
  });

  it("polls trust recovery on unlock/vault only after unreachable trust error", () => {
    expect(
      shouldPollExtensionTrustRecovery({
        screen: "unlock",
        trustStatus: "error",
        serverUnreachable: true,
      }),
    ).toBe(true);
    expect(
      shouldPollExtensionTrustRecovery({
        screen: "unlock",
        trustStatus: "error",
        serverUnreachable: false,
      }),
    ).toBe(false);
    expect(shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "trusted" })).toBe(
      false,
    );
  });

  it("reloads vault data when trust recovers while already unlocked", () => {
    expect(
      shouldReloadVaultAfterTrustRecovery({
        nextTrustStatus: "trusted",
        hasUnlockSecrets: true,
      }),
    ).toBe(true);
    expect(
      shouldReloadVaultAfterTrustRecovery({
        nextTrustStatus: "trusted",
        hasUnlockSecrets: false,
      }),
    ).toBe(false);
  });

  it("maps transport and 5xx vault load errors to a localized offline message", () => {
    const t = (key: string) =>
      key === EXTENSION_NO_SERVER_CONNECTION_I18N_KEY ? "No connection to the server" : key;
    expect(formatExtensionPopupError(new TypeError("Failed to fetch"), t)).toBe(
      "No connection to the server",
    );
    expect(
      formatExtensionPopupError(
        Object.assign(new Error("UNKNOWN: Service Unavailable"), {
          name: "ApiRequestError",
          status: 503,
        }),
        t,
      ),
    ).toBe("No connection to the server");
    expect(
      formatExtensionPopupError(
        Object.assign(new Error("FORBIDDEN"), { name: "ApiRequestError", status: 403 }),
        t,
      ),
    ).toBe("FORBIDDEN");
  });

  it("paints cached workspace offline and avoids Workspace+email without cache", () => {
    expect(
      resolveExtensionOfflineVaultHeader({
        serverOffline: true,
        currentWorkspaceName: "Home",
      }),
    ).toEqual({ titleMode: "workspace", showEmailFallback: false });
    expect(
      resolveExtensionOfflineVaultHeader({
        serverOffline: true,
        currentWorkspaceName: null,
      }),
    ).toEqual({ titleMode: "offline", showEmailFallback: false });
    expect(
      extensionOfflineVaultUiSnapshotIsUsable({
        version: 1,
        currentWorkspaceId: null,
        workspaces: [],
        vaultsByWorkspaceId: {},
      }),
    ).toBe(false);
  });

  it("shows the cached-data offline banner only when painting from cache", () => {
    expect(
      shouldShowExtensionOfflineCachedBanner({
        serverOffline: true,
        hasCachedWorkspaceData: true,
      }),
    ).toBe(true);
    expect(
      shouldShowExtensionOfflineCachedBanner({
        serverOffline: true,
        hasCachedWorkspaceData: false,
      }),
    ).toBe(false);
    expect(
      shouldShowExtensionOfflineCachedBanner({
        serverOffline: false,
        hasCachedWorkspaceData: true,
      }),
    ).toBe(false);
  });
});
