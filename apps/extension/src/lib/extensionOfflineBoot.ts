/**
 * Popup boot routing when device trust cannot be confirmed because the server
 * is unreachable. Offline unlock is allowed only when a previously signed-in
 * account left a usable encrypted vault cache on this device.
 *
 * Security: this never treats a server session as valid for network actions.
 * Unlock still requires the user secret (PRF / PIN wrap / master password) to
 * decrypt the local cache. No key material is persisted by this helper.
 */

export type ExtensionTrustErrorBootScreen = "unlock" | "sign-in";

export type ExtensionPopupScreen =
  | "loading"
  | "server"
  | "signing-in"
  | "pending"
  | "blocked"
  | "rejected"
  | "unlock"
  | "vault"
  | "error";

/** True when the local encrypted vault cache can be unlocked offline. */
export function extensionVaultCacheIsUsable(
  bundle:
    | {
        encrypted_private_key?: { payload?: string | null } | null;
      }
    | null
    | undefined,
): boolean {
  const payload = bundle?.encrypted_private_key?.payload;
  return typeof payload === "string" && payload.trim().length > 0;
}

/**
 * Map a transient device-trust failure to the popup screen.
 * Cache present → lock screen; no cache → sign-in (same as a wiped account).
 */
export function resolveExtensionTrustErrorBoot(input: {
  hasLocalVaultCache: boolean;
}): ExtensionTrustErrorBootScreen {
  return input.hasLocalVaultCache ? "unlock" : "sign-in";
}

/**
 * While the lock/vault UI is shown after an offline trust failure, keep polling
 * so a reachable server can restore the normal trusted-device flow.
 */
export function shouldPollExtensionTrustRecovery(input: {
  screen: ExtensionPopupScreen;
  trustStatus: string | null | undefined;
}): boolean {
  return (
    (input.screen === "unlock" || input.screen === "vault") && input.trustStatus === "error"
  );
}
