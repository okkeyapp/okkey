/**
 * Popup boot routing when device trust cannot be confirmed because the server
 * is unreachable. Offline unlock is allowed only when:
 * - the failure is genuine unreachability (transport / timeout / 5xx), and
 * - a previously signed-in account left a usable encrypted vault cache here.
 *
 * Auth answers (401 / 403 / 404) and explicit blocked/rejected/pending trust
 * outcomes never use this path.
 *
 * Security: this never treats a server session as valid for network actions.
 * Offline unlock still requires PRF biometrics or PIN to decrypt the local
 * cache — or an already-fresh chrome.storage.session unlock record under the
 * existing idle-timeout rules (no new persistence). Master password unlock
 * needs the server share and is not an offline path.
 */

export type ExtensionTrustErrorBootScreen = "unlock" | "sign-in" | "error";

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
 * Map a device-trust `error` snapshot to the popup screen.
 * Offline lock/sign-in only when `serverUnreachable`; otherwise keep the error UI.
 */
export function resolveExtensionTrustErrorBoot(input: {
  hasLocalVaultCache: boolean;
  serverUnreachable: boolean;
}): ExtensionTrustErrorBootScreen {
  if (!input.serverUnreachable) {
    return "error";
  }
  return input.hasLocalVaultCache ? "unlock" : "sign-in";
}

/**
 * While the lock/vault UI is shown after an offline trust failure, keep polling
 * so a reachable server can restore the normal trusted-device flow.
 */
export function shouldPollExtensionTrustRecovery(input: {
  screen: ExtensionPopupScreen;
  trustStatus: string | null | undefined;
  serverUnreachable?: boolean;
}): boolean {
  return (
    (input.screen === "unlock" || input.screen === "vault") &&
    input.trustStatus === "error" &&
    input.serverUnreachable === true
  );
}

/**
 * When trust recovers to trusted while the vault is already unlocked offline,
 * remount vault data (workspaces / vaults / items) without another unlock.
 */
export function shouldReloadVaultAfterTrustRecovery(input: {
  nextTrustStatus: string;
  hasUnlockSecrets: boolean;
}): boolean {
  return input.hasUnlockSecrets && input.nextTrustStatus === "trusted";
}

/**
 * Map server trust status to the blocked / rejected popup screens.
 * Both Chromium and Firefox must keep the account session and show this UI
 * instead of wiping back to the sign-in form.
 */
export function resolveExtensionBlockedOrRejectedScreen(
  status: string,
): "blocked" | "rejected" | null {
  if (status === "blocked") {
    return "blocked";
  }
  if (status === "rejected") {
    return "rejected";
  }
  return null;
}
