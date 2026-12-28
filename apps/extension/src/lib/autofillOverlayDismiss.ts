/**
 * Pure decision logic for dismissing the in-page autofill overlay (suggestion list,
 * generator panels, tooltips) via Escape, outside click or the list close button.
 * Save / save-form / unlock-save popups are intentionally never dismissible here.
 */

export type AutofillOverlayModeLike =
  | "hidden"
  | "list"
  | "password-generator"
  | "username-generator"
  | "unlock-tooltip"
  | "empty-tooltip"
  | "save"
  | "save-form"
  | "unlock-save";

const DISMISSIBLE_MODES: ReadonlySet<string> = new Set([
  "list",
  "password-generator",
  "username-generator",
  "unlock-tooltip",
  "empty-tooltip",
]);

/** True for overlay modes that Escape / outside click may close. */
export function isDismissibleOverlayMode(mode: string): boolean {
  return DISMISSIBLE_MODES.has(mode);
}

export function isGeneratorOverlayMode(mode: string): boolean {
  return mode === "password-generator" || mode === "username-generator";
}

/** Whether a keydown should close the overlay (Escape, not during IME composition). */
export function shouldHandleEscapeKey(
  event: { key: string; isComposing?: boolean; keyCode?: number },
  mode: string,
): boolean {
  if (event.key !== "Escape") {
    return false;
  }
  if (event.isComposing || event.keyCode === 229) {
    return false;
  }
  return isDismissibleOverlayMode(mode);
}

function nodeIsOrContains(container: unknown, node: unknown): boolean {
  if (!container || !node) {
    return false;
  }
  if (container === node) {
    return true;
  }
  return typeof (container as Node).contains === "function" && (container as Node).contains(node as Node);
}

export type OverlayPointerContext = {
  target: EventTarget | null;
  /** Result of `event.composedPath()` (may be empty). */
  path?: readonly EventTarget[];
  /** Overlay shadow host element. */
  host: Element | null;
  /** Focused autofill field. */
  activeInput: Element | null;
  /** Field the toggle is anchored to (may differ from `activeInput`). */
  anchorInput?: Element | null;
};

/** True when the pointer event belongs to the overlay host or the active / anchor field. */
export function isPointerInsideOverlay(ctx: OverlayPointerContext): boolean {
  const { target, path, host, activeInput, anchorInput } = ctx;
  const fields = [activeInput, anchorInput ?? null];
  if (host && (target === host || path?.includes(host))) {
    return true;
  }
  for (const field of fields) {
    if (!field) {
      continue;
    }
    if (target === field || path?.includes(field) || nodeIsOrContains(field, target)) {
      return true;
    }
  }
  return false;
}

/** True when a pointer event should dismiss the open dropdown / generator / tooltip. */
export function shouldDismissOnOutsidePointer(
  mode: string,
  ctx: OverlayPointerContext,
): boolean {
  if (!isDismissibleOverlayMode(mode)) {
    return false;
  }
  return !isPointerInsideOverlay(ctx);
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Compact header row with the close button for the suggestion list panel. */
export function listCloseButtonHtml(ariaLabel: string, iconUrl: string): string {
  return `<div class="list-header"><button type="button" class="close-btn list-close-btn" data-list-close="1" aria-label="${escapeAttr(ariaLabel)}"><img src="${escapeAttr(iconUrl)}" alt="" /></button></div>`;
}
