import type { AutofillPendingSavePayload } from "./autofillMessages.ts";

/** Overlay modes that mean a save/update offer is already on screen. */
const SAVE_OFFER_VISIBLE_MODES = new Set(["save", "save-form", "unlock-save"]);

/**
 * Only an authoritative "nothing to offer" answer (identical credentials already stored)
 * may drop the pending offer. "signed-out" / "locked" are transient: the user can sign in
 * or unlock later and the offer must still be restorable.
 */
export function shouldClearPendingAfterSaveOffer(status: string): boolean {
  return status === "none";
}

export type RestoreDecisionInput = {
  isTopFrame: boolean;
  isOauthIdpHost: boolean;
  /** True when this page already shows (or holds) the same offer. */
  offerVisible: boolean;
  pending: Pick<AutofillPendingSavePayload, "dismissed" | "interacted">;
};

/** Whether a pending offer fetched from the background should be shown on this page. */
export function shouldRestorePendingSave(input: RestoreDecisionInput): boolean {
  if (!input.isTopFrame || input.isOauthIdpHost || input.offerVisible) {
    return false;
  }
  return !(input.pending.dismissed || input.pending.interacted);
}

export function isSaveOfferVisibleMode(overlayMode: string): boolean {
  return SAVE_OFFER_VISIBLE_MODES.has(overlayMode);
}

/**
 * When a submitted form is not an auth form (checkout/search/...), the early-staged offer
 * is rolled back. If an unanswered offer existed before staging it must be put back
 * instead of being cleared.
 */
export function resolveDropStagedAction<T>(
  previous: T | null,
): { kind: "restore"; offer: T } | { kind: "clear" } {
  return previous ? { kind: "restore", offer: previous } : { kind: "clear" };
}
