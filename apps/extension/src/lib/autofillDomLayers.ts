/**
 * DOM extraction layers for autofill: orphan fields, nested forms, visibility,
 * open shadow roots. Closed shadow DOM is out of scope.
 *
 * Cross-origin iframes: the content script runs in each frame with that frame's
 * URL. Fill is allowed when credentials were matched to the frame origin (never
 * reuse the top page's credential for a third-party frame).
 */

import { queryAutofillInputs } from "./autofillFieldClassify.ts";

export type AutofillFieldGroup = {
  /** Containing `<form>`, or null for an orphan logical group. */
  form: HTMLFormElement | null;
  /** Fields belonging to this logical form (visible candidates only when filtered). */
  inputs: HTMLInputElement[];
  /** True when fields sit outside any `<form>`. */
  orphan: boolean;
  /** True when this `<form>` is nested inside another `<form>`. */
  nested: boolean;
};

type ClientRectLike = {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
};

function overflowAxisClips(value: string): boolean {
  return value === "hidden" || value === "clip";
}

function ancestorOverflowClips(style: CSSStyleDeclaration): boolean {
  const ox = style.overflowX || style.overflow;
  const oy = style.overflowY || style.overflow;
  return (
    overflowAxisClips(ox) ||
    overflowAxisClips(oy) ||
    overflowAxisClips(style.overflow) ||
    style.contentVisibility === "hidden"
  );
}

/** True when clip-path / legacy clip fully hides the painted area. */
function styleFullyClipsPaint(style: CSSStyleDeclaration): boolean {
  const clipPath =
    style.clipPath ||
    (typeof style.getPropertyValue === "function" ? style.getPropertyValue("clip-path") : "");
  if (clipPath && clipPath !== "none") {
    const normalized = clipPath.replace(/\s+/g, "").toLowerCase();
    if (
      normalized.includes("inset(100%") ||
      normalized.includes("inset(50%") ||
      normalized === "circle(0)" ||
      normalized.startsWith("circle(0px") ||
      normalized.startsWith("circle(0%") ||
      normalized === "polygon(0px0px,0px0px,0px0px,0px0px)"
    ) {
      return true;
    }
  }
  // Legacy CSS clip (only applies when positioned).
  const clip = style.clip;
  if (clip && clip !== "auto" && style.position !== "static") {
    // rect(0px, 0px, 0px, 0px) / rect(0, 0, 0, 0)
    if (/^rect\(\s*0(px|%)?\s*,\s*0(px|%)?\s*,\s*0(px|%)?\s*,\s*0(px|%)?\s*\)$/i.test(clip)) {
      return true;
    }
  }
  return false;
}

/**
 * Minimum visible overlap (CSS px) after ancestor clipping to count as fillable.
 * Slivers of 1–3px (collapsed steps / honeypots such as `height:1px;overflow:hidden`)
 * are not usable inputs; real fields are typically ≥16–24px tall. Exclusive bound:
 * an overlap of exactly 4px still passes.
 */
export const MIN_VISIBLE_CLIP_OVERLAP_PX = 4;

/**
 * True when an ancestor clips this element's border box to a near-zero visible area
 * (height:0 / width:0 / tiny overflow:hidden|clip containers, clip-path, legacy clip).
 * Matches identifier-first and honeypot patterns where getClientRects() stays non-zero.
 */
export function isClippedByAncestor(
  el: Element,
  rect: ClientRectLike,
  view: Window,
): boolean {
  let parent: Element | null = el.parentElement;
  const root = el.ownerDocument?.documentElement ?? null;
  while (parent && parent !== root) {
    const style = view.getComputedStyle(parent);
    if (styleFullyClipsPaint(style)) {
      return true;
    }
    if (ancestorOverflowClips(style)) {
      const pr = parent.getBoundingClientRect();
      // Sub-threshold clipper: children have no usable painted area.
      if (
        pr.width < MIN_VISIBLE_CLIP_OVERLAP_PX ||
        pr.height < MIN_VISIBLE_CLIP_OVERLAP_PX
      ) {
        return true;
      }
      // Fully outside the clipping box.
      if (
        rect.bottom <= pr.top ||
        rect.top >= pr.bottom ||
        rect.right <= pr.left ||
        rect.left >= pr.right
      ) {
        return true;
      }
      // Intersection thinner than the minimum usable fill target on either axis.
      const overlapW = Math.min(rect.right, pr.right) - Math.max(rect.left, pr.left);
      const overlapH = Math.min(rect.bottom, pr.bottom) - Math.max(rect.top, pr.top);
      if (
        overlapW < MIN_VISIBLE_CLIP_OVERLAP_PX ||
        overlapH < MIN_VISIBLE_CLIP_OVERLAP_PX
      ) {
        return true;
      }
    }
    parent = parent.parentElement;
  }
  return false;
}

/**
 * Shared visibility check for form-type detection and fill.
 * Hidden / zero-size / off-screen / aria-hidden / inert / ancestor-clipped fields
 * must never count as credentials or receive values.
 */
export function isElementVisiblyFillable(
  el: HTMLInputElement | HTMLTextAreaElement,
  options?: {
    allowZeroOpacityParent?: boolean;
    /**
     * When true, ignore `readOnly` (content script briefly sets readOnly while
     * suppressing native autocomplete on focus).
     */
    allowReadonly?: boolean;
  },
): boolean {
  if (el.disabled || (el.readOnly && !options?.allowReadonly)) {
    return false;
  }
  if ((el instanceof HTMLInputElement && el.type.toLowerCase() === "hidden") || el.hidden) {
    return false;
  }
  if (el.getAttribute("aria-hidden") === "true") {
    return false;
  }
  // Walk ancestors for aria-hidden / inert.
  let ancestor: Element | null = el.parentElement;
  while (ancestor) {
    if (ancestor.getAttribute?.("aria-hidden") === "true") {
      return false;
    }
    if (ancestor.hasAttribute?.("inert")) {
      return false;
    }
    ancestor = ancestor.parentElement;
  }

  const view = el.ownerDocument.defaultView;
  const style = view?.getComputedStyle(el);
  if (style) {
    if (style.visibility === "hidden" || style.display === "none") {
      return false;
    }
    if (styleFullyClipsPaint(style)) {
      return false;
    }
    const opacity = Number.parseFloat(style.opacity || "1");
    if (!options?.allowZeroOpacityParent && Number.isFinite(opacity) && opacity === 0) {
      return false;
    }
    const rects = el.getClientRects();
    if (rects.length === 0) {
      return false;
    }
    const rect = rects[0];
    if (!rect || rect.width < 1 || rect.height < 1) {
      return false;
    }
    // Off-screen: far outside the viewport (common honeypot / collapsed patterns).
    if (view) {
      const vw = view.innerWidth || view.document.documentElement.clientWidth || 0;
      const vh = view.innerHeight || view.document.documentElement.clientHeight || 0;
      if (
        rect.right < -50 ||
        rect.bottom < -50 ||
        (vw > 0 && rect.left > vw + 50) ||
        (vh > 0 && rect.top > vh + 50)
      ) {
        return false;
      }
      if (isClippedByAncestor(el, rect, view)) {
        return false;
      }
    }
  } else if (el.getClientRects().length === 0) {
    return false;
  }
  return true;
}

/**
 * Extract logical field groups: each nested form separately, then top-level forms,
 * then attach nearby orphan login companions (HTML parser drops nested `<form>` and
 * can leave the password outside the closed outer form), then remaining orphans.
 *
 * Walks open shadow roots via {@link queryAutofillInputs}.
 */
export function extractAutofillFieldGroups(root: ParentNode): AutofillFieldGroup[] {
  const allInputs = queryAutofillInputs(root);
  const forms = collectForms(root);
  const assigned = new Set<HTMLInputElement>();
  const groups: AutofillFieldGroup[] = [];

  // Nested forms first (deepest), then remaining forms.
  const orderedForms = [...forms].sort((a, b) => depth(b) - depth(a));
  for (const form of orderedForms) {
    const inputs = allInputs.filter((input) => {
      if (assigned.has(input)) {
        return false;
      }
      const owner = input.form ?? closestForm(input);
      return owner === form;
    });
    if (inputs.length === 0) {
      continue;
    }
    for (const input of inputs) {
      assigned.add(input);
    }
    const nested = Boolean(form.parentElement && closestForm(form.parentElement));
    groups.push({ form, inputs, orphan: false, nested });
  }

  const orphans = allInputs.filter((input) => {
    if (assigned.has(input)) {
      return false;
    }
    return !input.form && !closestForm(input);
  });

  // Pair orphan username/password with nearby incomplete login forms (parser-dropped nested forms).
  attachNearbyOrphanLoginCompanions(groups, orphans, assigned);

  const remainingOrphans = orphans.filter((input) => !assigned.has(input));
  if (remainingOrphans.length > 0) {
    groups.push({ form: null, inputs: remainingOrphans, orphan: true, nested: false });
  }

  return groups;
}

/**
 * Inputs for the logical autofill group containing `anchor` (form + nearby orphans).
 * Falls back to the owning form or the document when no group match exists.
 */
export function resolveLogicalAutofillInputs(anchor: HTMLInputElement): HTMLInputElement[] {
  const doc = anchor.ownerDocument;
  if (!doc) {
    return [anchor];
  }
  const groups = extractAutofillFieldGroups(doc);
  const matched = groups.find((group) => group.inputs.includes(anchor));
  if (matched && matched.inputs.length > 0) {
    return matched.inputs;
  }
  const form = anchor.form ?? closestForm(anchor);
  if (form) {
    return queryAutofillInputs(form);
  }
  return queryAutofillInputs(doc);
}

/**
 * Attach orphan password/username fields that sit next to a form which is missing
 * the complementary login field after the HTML parser dropped a nested `<form>`.
 * Search fields are never attached.
 */
function attachNearbyOrphanLoginCompanions(
  groups: AutofillFieldGroup[],
  orphans: HTMLInputElement[],
  assigned: Set<HTMLInputElement>,
): void {
  for (const group of groups) {
    if (!group.form || group.orphan) {
      continue;
    }
    const hasPassword = group.inputs.some(isVisiblePasswordInput);
    const hasIdentifier = group.inputs.some(isVisibleLoginIdentifierInput);
    if (hasPassword === hasIdentifier) {
      // Complete login shape, or neither side — leave orphans alone.
      continue;
    }

    const needed: "password" | "identifier" = hasIdentifier ? "password" : "identifier";
    const companion = pickNearestOrphanCompanion(group.form, orphans, assigned, needed);
    if (!companion) {
      continue;
    }
    group.inputs.push(companion);
    assigned.add(companion);
  }
}

function pickNearestOrphanCompanion(
  form: HTMLFormElement,
  orphans: HTMLInputElement[],
  assigned: Set<HTMLInputElement>,
  needed: "password" | "identifier",
): HTMLInputElement | null {
  const candidates = orphans.filter((input) => {
    if (assigned.has(input)) {
      return false;
    }
    if (!isElementVisiblyFillable(input)) {
      return false;
    }
    if (isSearchLikeInput(input)) {
      return false;
    }
    if (needed === "password") {
      return isVisiblePasswordInput(input);
    }
    return isVisibleLoginIdentifierInput(input);
  });
  if (candidates.length === 0) {
    return null;
  }

  // Prefer orphans that share the form's parent and follow it in DOM order
  // (typical nested-form parse: </form> closes early, password remains as sibling).
  const parent = form.parentElement;
  const scored = candidates.map((input) => {
    let score = documentOrderDistance(form, input);
    if (parent && input.parentElement === parent) {
      score -= 1000;
      if (isFollowingSiblingOf(form, input)) {
        score -= 500;
      }
    }
    return { input, score };
  });
  scored.sort((a, b) => a.score - b.score);
  return scored[0]?.input ?? null;
}

function isVisiblePasswordInput(el: HTMLInputElement): boolean {
  return el.type.toLowerCase() === "password" && isElementVisiblyFillable(el);
}

function isVisibleLoginIdentifierInput(el: HTMLInputElement): boolean {
  if (!isElementVisiblyFillable(el) || isSearchLikeInput(el)) {
    return false;
  }
  const type = el.type.toLowerCase();
  if (type === "password" || type === "hidden" || type === "submit" || type === "button") {
    return false;
  }
  if (type === "email" || type === "tel") {
    return true;
  }
  if (type !== "text" && type !== "") {
    return false;
  }
  const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
  const name = `${el.name || ""} ${el.id || ""}`.toLowerCase();
  if (
    /(?:^|[\s_-])(?:username|user|email|login|e-?mail)(?:$|[\s_-])/i.test(name) ||
    ac.includes("username") ||
    ac.includes("email") ||
    ac === "on" ||
    ac === ""
  ) {
    // Bare text without deny markers — treat as identifier candidate for pairing.
    return true;
  }
  return false;
}

function isSearchLikeInput(el: HTMLInputElement): boolean {
  const type = el.type.toLowerCase();
  if (type === "search") {
    return true;
  }
  const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
  if (ac === "search" || ac.endsWith("-search") || ac.split(/\s+/).includes("search")) {
    return true;
  }
  const name = `${el.name || ""} ${el.id || ""}`.toLowerCase();
  return /(?:^|[\s_-])(?:q|query|search|s)(?:$|[\s_-])/i.test(name);
}

function isFollowingSiblingOf(form: Element, input: Element): boolean {
  let sibling: Element | null = form.nextElementSibling;
  while (sibling) {
    if (sibling === input || sibling.contains(input)) {
      return true;
    }
    sibling = sibling.nextElementSibling;
  }
  return false;
}

function documentOrderDistance(a: Element, b: Element): number {
  const position = a.compareDocumentPosition(b);
  if (position & Node.DOCUMENT_POSITION_FOLLOWING) {
    return nodeTraversalDistance(a, b);
  }
  if (position & Node.DOCUMENT_POSITION_PRECEDING) {
    return 10_000 + nodeTraversalDistance(b, a);
  }
  return 50_000;
}

function nodeTraversalDistance(from: Element, to: Element): number {
  let distance = 0;
  const visit = (node: Node): boolean => {
    if (node === to) {
      return true;
    }
    for (const child of Array.from(node.childNodes)) {
      distance += 1;
      if (visit(child)) {
        return true;
      }
    }
    return false;
  };
  let cursor: Node | null = from;
  while (cursor) {
    let sibling = cursor.nextSibling;
    while (sibling) {
      distance += 1;
      if (visit(sibling)) {
        return distance;
      }
      sibling = sibling.nextSibling;
    }
    cursor = cursor.parentNode;
    distance += 10;
  }
  return distance + 50_000;
}

function collectForms(root: ParentNode): HTMLFormElement[] {
  const found: HTMLFormElement[] = [];
  const visit = (node: ParentNode): void => {
    const list =
      typeof (node as ParentNode & { querySelectorAll?: unknown }).querySelectorAll === "function"
        ? Array.from((node as ParentNode).querySelectorAll("form"))
        : [];
    for (const el of list) {
      if (el instanceof HTMLFormElement) {
        found.push(el);
      }
    }
    const hosts =
      typeof (node as ParentNode & { querySelectorAll?: unknown }).querySelectorAll === "function"
        ? Array.from((node as ParentNode).querySelectorAll("*"))
        : [];
    for (const host of hosts) {
      if (!(host instanceof Element)) {
        continue;
      }
      const shadow = (host as HTMLElement).shadowRoot;
      if (shadow) {
        visit(shadow);
      }
    }
  };
  visit(root);
  return found;
}

function closestForm(el: Element): HTMLFormElement | null {
  try {
    const found = el.closest("form");
    return found instanceof HTMLFormElement ? found : null;
  } catch {
    return null;
  }
}

function depth(el: Element): number {
  let n = 0;
  let cur: Element | null = el;
  while (cur) {
    n += 1;
    cur = cur.parentElement;
  }
  return n;
}

/**
 * True when `frame` (or current window) is a cross-origin descendant of `top`.
 * Accessing `top.location` throws when origins differ — that throw means foreign.
 */
export function isForeignOriginFrame(
  frameWindow: Window | null | undefined = typeof window !== "undefined" ? window : undefined,
): boolean {
  if (!frameWindow) {
    return false;
  }
  try {
    const topWin = frameWindow.top;
    if (!topWin || topWin === frameWindow) {
      return false;
    }
    // Same-origin access succeeds; compare origins explicitly.
    const frameOrigin = frameWindow.location.origin;
    const topOrigin = topWin.location.origin;
    return frameOrigin !== topOrigin;
  } catch {
    // Cross-origin frame: browser blocks top.location → treat as foreign.
    return true;
  }
}

export type FrameFillGateOptions = {
  /**
   * Set when the caller already matched credentials to THIS frame's origin
   * (e.g. broker `loginItemMatchesTab` against the frame `pageUrl`).
   * Required to fill a cross-origin frame; never set from the top page's URL.
   */
  credentialMatchedToFrameOrigin?: boolean;
};

/**
 * Security gate for writing values into the current frame.
 * - Same-origin iframes / top frame: always allowed at the DOM layer.
 * - Cross-origin frames: only when {@link FrameFillGateOptions.credentialMatchedToFrameOrigin}
 *   is true (credential URL matched the frame origin, not the top page).
 *
 * @deprecated Prefer {@link assertFrameFillAllowed}; kept as an alias for older call sites.
 */
export function assertSameOriginFillAllowed(
  frameWindow: Window | null | undefined = typeof window !== "undefined" ? window : undefined,
  options?: FrameFillGateOptions,
): boolean {
  return assertFrameFillAllowed(frameWindow, options);
}

/**
 * Whether this frame may receive autofill writes.
 * Cross-origin frames require an explicit credential↔frame-origin match.
 */
export function assertFrameFillAllowed(
  frameWindow: Window | null | undefined = typeof window !== "undefined" ? window : undefined,
  options?: FrameFillGateOptions,
): boolean {
  if (!isForeignOriginFrame(frameWindow)) {
    return true;
  }
  return Boolean(options?.credentialMatchedToFrameOrigin);
}
