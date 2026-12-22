/**
 * Corpus-capture visibility helpers (tooling only; not used by the extension classifier).
 *
 * A password present in the DOM but clipped by an overflow:hidden ancestor (common in
 * identifier-first login steps) must not count as visible for annotator-A labeling.
 * Sibling overlays such as cookie banners are intentionally NOT treated as hiding the
 * field — labeling rule: a field under a cookie banner is still labeled.
 */

export type VisibilityWindow = Pick<Window, "getComputedStyle" | "innerWidth" | "innerHeight">;

function ancestorHidesElement(el: Element, win: VisibilityWindow): boolean {
  let parent = el.parentElement;
  while (parent) {
    const style = win.getComputedStyle(parent);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0" ||
      style.contentVisibility === "hidden"
    ) {
      return true;
    }
    parent = parent.parentElement;
  }
  return false;
}

/**
 * True when the element's border box is fully outside an overflow-clipped ancestor.
 * Matches the capture bug where identifier-first password fields sit in a zero-height
 * or clipped step container while still having a non-zero getClientRects() box.
 */
export function isClippedByOverflowAncestor(
  el: Element,
  rect: { top: number; right: number; bottom: number; left: number },
  win: VisibilityWindow,
): boolean {
  let parent = el.parentElement;
  while (parent && parent !== el.ownerDocument?.documentElement) {
    const style = win.getComputedStyle(parent);
    const ox = style.overflowX || style.overflow;
    const oy = style.overflowY || style.overflow;
    const clips =
      ox === "hidden" ||
      ox === "clip" ||
      oy === "hidden" ||
      oy === "clip" ||
      style.overflow === "hidden" ||
      style.overflow === "clip" ||
      style.contentVisibility === "hidden";
    if (clips) {
      const pr = parent.getBoundingClientRect();
      if (
        rect.bottom <= pr.top ||
        rect.top >= pr.bottom ||
        rect.right <= pr.left ||
        rect.left >= pr.right
      ) {
        return true;
      }
    }
    parent = parent.parentElement;
  }
  return false;
}

/**
 * Effectively on-screen and fillable for corpus labeling.
 * Does not treat sibling overlays (cookie banners) as hiding the field.
 */
export function isEffectivelyVisible(
  el: HTMLInputElement,
  win: VisibilityWindow = window,
): boolean {
  if (el.disabled || el.type === "hidden") {
    return false;
  }
  const style = win.getComputedStyle(el);
  if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
    return false;
  }
  if (ancestorHidesElement(el, win)) {
    return false;
  }
  // Prefer the platform check when present (Chromium capture); jsdom tests use the
  // manual path below.
  const withCheck = el as HTMLInputElement & {
    checkVisibility?: (options?: {
      checkOpacity?: boolean;
      checkVisibilityCSS?: boolean;
      contentVisibilityAuto?: boolean;
    }) => boolean;
  };
  if (typeof withCheck.checkVisibility === "function") {
    if (
      !withCheck.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
        contentVisibilityAuto: true,
      })
    ) {
      return false;
    }
  }
  const rects = el.getClientRects();
  if (!rects.length) {
    return false;
  }
  const rect = rects[0]!;
  if (rect.width < 2 || rect.height < 2) {
    return false;
  }
  if (
    rect.right < 0 ||
    rect.bottom < 0 ||
    rect.left > win.innerWidth ||
    rect.top > win.innerHeight
  ) {
    return false;
  }
  if (isClippedByOverflowAncestor(el, rect, win)) {
    return false;
  }
  return true;
}
