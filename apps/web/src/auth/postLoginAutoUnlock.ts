import type { DeviceTrustStatus } from "./deviceTrust";

export type PostLoginAutoUnlockDecision =
  | "wait"
  | "wipe"
  | "attempt_unlock"
  | "noop";

/**
 * Decide what to do with a retained login master password after session apply.
 * Kept pure so unit tests can cover every login outcome without mounting the app.
 */
export function decidePostLoginAutoUnlock(input: {
  hasPendingPassword: boolean;
  unlockAttemptInFlight: boolean;
  accessToken: string | null;
  userId: string | null;
  deviceTrustStatus: DeviceTrustStatus | "idle";
  vaultUnlocked: boolean;
  vaultUnlockBootstrapLoading: boolean;
}): PostLoginAutoUnlockDecision {
  if (!input.hasPendingPassword && !input.unlockAttemptInFlight) {
    return "noop";
  }
  if (!input.accessToken || !input.userId) {
    return "wait";
  }
  if (input.deviceTrustStatus === "idle" || input.deviceTrustStatus === "checking") {
    return "wait";
  }
  if (input.deviceTrustStatus !== "trusted") {
    return "wipe";
  }
  if (input.vaultUnlocked) {
    return "wipe";
  }
  if (input.vaultUnlockBootstrapLoading) {
    return "wait";
  }
  if (!input.hasPendingPassword) {
    // Password already taken by an in-flight attempt.
    return "wait";
  }
  return "attempt_unlock";
}
