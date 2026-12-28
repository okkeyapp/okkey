/** Overlay modes that show an in-page save offer. */
const SAVE_OFFER_MODES = new Set(["save", "save-form", "unlock-save"]);

export type SaveOfferRefreshInput = {
  lastSaveOfferKey: string | null;
  offerKey: string;
  overlayMode: string;
  /** Set when the vault was just unlocked and a locked prompt must be re-evaluated. */
  afterUnlock?: boolean;
};

/**
 * True when the offer is already on screen and the saveOffer query can be skipped
 * (anti-flicker for SPA URL churn). A locked "unlock-save" prompt is never final:
 * after unlock it must be re-evaluated even though the offer key is unchanged.
 */
export function shouldSkipSaveOfferQuery(input: SaveOfferRefreshInput): boolean {
  if (input.lastSaveOfferKey !== input.offerKey) {
    return false;
  }
  if (input.afterUnlock && input.overlayMode === "unlock-save") {
    return false;
  }
  return SAVE_OFFER_MODES.has(input.overlayMode);
}

/**
 * Tracks one in-flight refresh per offer key so duplicate unlocked broadcasts
 * (popup + toolbar session restore) do not query twice. `cancel()` invalidates
 * running refreshes when the prompt is dismissed or the script is torn down.
 */
export type SaveOfferRefreshGuard = {
  begin(offerKey: string): boolean;
  isCurrent(offerKey: string): boolean;
  end(offerKey: string): void;
  cancel(): void;
};

export function createSaveOfferRefreshGuard(): SaveOfferRefreshGuard {
  let activeKey: string | null = null;
  return {
    begin(offerKey) {
      if (activeKey === offerKey) {
        return false;
      }
      activeKey = offerKey;
      return true;
    },
    isCurrent(offerKey) {
      return activeKey === offerKey;
    },
    end(offerKey) {
      if (activeKey === offerKey) {
        activeKey = null;
      }
    },
    cancel() {
      activeKey = null;
    },
  };
}

/** Minimal runtime.onMessage shape used by the content script. */
export type MessageListenerTarget<L> = {
  addListener(listener: L): void;
  removeListener(listener: L): void;
};

/**
 * Registers a message listener and returns an idempotent disposer
 * (called on content-script invalidation).
 */
export function subscribeMessageListener<L>(target: MessageListenerTarget<L>, listener: L): () => void {
  let active = true;
  target.addListener(listener);
  return () => {
    if (!active) {
      return;
    }
    active = false;
    target.removeListener(listener);
  };
}
