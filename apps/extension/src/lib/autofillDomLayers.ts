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

function readClipPathValue(style: CSSStyleDeclaration): string {
  return (
    style.clipPath ||
    (typeof style.getPropertyValue === "function" ? style.getPropertyValue("clip-path") : "") ||
    ""
  );
}

/** True when clip-path / legacy clip fully hides the painted area. */
function styleFullyClipsPaint(style: CSSStyleDeclaration): boolean {
  const clipPath = readClipPathValue(style);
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

/** Split CSS value lists, keeping `calc(...)` tokens intact. */
function splitCssValueList(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of input) {
    if (ch === "(") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if ((/\s/.test(ch) || ch === ",") && depth === 0) {
      if (current) {
        parts.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) {
    parts.push(current);
  }
  return parts;
}

/**
 * Resolve a CSS length against a reference size (border-box width or height).
 * Supports px, %, 0, and simple `calc(100% - Npx)`.
 */
function resolveCssLength(raw: string, referenceSize: number): number | null {
  const value = raw.trim().toLowerCase();
  if (!value || value === "auto") {
    return null;
  }
  if (value === "0") {
    return 0;
  }
  const pxMatch = /^(-?\d+(?:\.\d+)?)px$/.exec(value);
  if (pxMatch) {
    return Number(pxMatch[1]);
  }
  const percentMatch = /^(-?\d+(?:\.\d+)?)%$/.exec(value);
  if (percentMatch) {
    return (Number(percentMatch[1]) / 100) * referenceSize;
  }
  const calcMatch = /^calc\(\s*100%\s*-\s*(-?\d+(?:\.\d+)?)px\s*\)$/.exec(value);
  if (calcMatch) {
    return referenceSize - Number(calcMatch[1]);
  }
  return null;
}

function overlapBelowFillThreshold(rect: ClientRectLike, clip: ClientRectLike): boolean {
  if (clip.width < MIN_VISIBLE_CLIP_OVERLAP_PX || clip.height < MIN_VISIBLE_CLIP_OVERLAP_PX) {
    return true;
  }
  if (
    rect.bottom <= clip.top ||
    rect.top >= clip.bottom ||
    rect.right <= clip.left ||
    rect.left >= clip.right
  ) {
    return true;
  }
  const overlapW = Math.min(rect.right, clip.right) - Math.max(rect.left, clip.left);
  const overlapH = Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top);
  return (
    overlapW < MIN_VISIBLE_CLIP_OVERLAP_PX || overlapH < MIN_VISIBLE_CLIP_OVERLAP_PX
  );
}

/**
 * Visible paint box for `clip-path: inset(...)`, in viewport coordinates.
 * Returns null when the value is missing or cannot be resolved.
 */
function paintClipRectFromInset(
  clipPath: string,
  parentRect: ClientRectLike,
): ClientRectLike | null {
  const match = /inset\((.+)\)/i.exec(clipPath.trim());
  if (!match) {
    return null;
  }
  let body = match[1]!.trim();
  const roundIdx = body.toLowerCase().search(/\sround\b/);
  if (roundIdx >= 0) {
    body = body.slice(0, roundIdx).trim();
  }
  const parts = splitCssValueList(body);
  if (parts.length < 1 || parts.length > 4) {
    return null;
  }
  let topRaw: string;
  let rightRaw: string;
  let bottomRaw: string;
  let leftRaw: string;
  if (parts.length === 1) {
    topRaw = rightRaw = bottomRaw = leftRaw = parts[0]!;
  } else if (parts.length === 2) {
    topRaw = bottomRaw = parts[0]!;
    rightRaw = leftRaw = parts[1]!;
  } else if (parts.length === 3) {
    topRaw = parts[0]!;
    rightRaw = leftRaw = parts[1]!;
    bottomRaw = parts[2]!;
  } else {
    topRaw = parts[0]!;
    rightRaw = parts[1]!;
    bottomRaw = parts[2]!;
    leftRaw = parts[3]!;
  }
  const top = resolveCssLength(topRaw, parentRect.height);
  const right = resolveCssLength(rightRaw, parentRect.width);
  const bottom = resolveCssLength(bottomRaw, parentRect.height);
  const left = resolveCssLength(leftRaw, parentRect.width);
  if (top == null || right == null || bottom == null || left == null) {
    return null;
  }
  const clipTop = parentRect.top + top;
  const clipLeft = parentRect.left + left;
  const clipRight = parentRect.right - right;
  const clipBottom = parentRect.bottom - bottom;
  return {
    top: clipTop,
    left: clipLeft,
    right: clipRight,
    bottom: clipBottom,
    width: clipRight - clipLeft,
    height: clipBottom - clipTop,
  };
}

/**
 * Visible paint box for legacy `clip: rect(...)`, in viewport coordinates.
 * Only applies when the element is positioned (not `static`).
 */
function paintClipRectFromLegacyClip(
  clip: string,
  position: string,
  parentRect: ClientRectLike,
): ClientRectLike | null {
  if (!clip || clip === "auto" || position === "static") {
    return null;
  }
  const match = /^rect\(\s*(.+)\s*\)$/i.exec(clip.trim());
  if (!match) {
    return null;
  }
  const parts = splitCssValueList(match[1]!);
  if (parts.length !== 4) {
    return null;
  }
  // rect(top, right, bottom, left) — lengths are relative to the border box.
  const top = resolveCssLength(parts[0]!, parentRect.height);
  const right = resolveCssLength(parts[1]!, parentRect.width);
  const bottom = resolveCssLength(parts[2]!, parentRect.height);
  const left = resolveCssLength(parts[3]!, parentRect.width);
  if (top == null || right == null || bottom == null || left == null) {
    return null;
  }
  const clipTop = parentRect.top + top;
  const clipLeft = parentRect.left + left;
  const clipRight = parentRect.left + right;
  const clipBottom = parentRect.top + bottom;
  return {
    top: clipTop,
    left: clipLeft,
    right: clipRight,
    bottom: clipBottom,
    width: clipRight - clipLeft,
    height: clipBottom - clipTop,
  };
}

/** Effective paint-clip rectangle from clip-path inset or legacy clip, if any. */
function ancestorPaintClipRect(
  style: CSSStyleDeclaration,
  parentRect: ClientRectLike,
): ClientRectLike | null {
  const clipPath = readClipPathValue(style);
  if (clipPath && clipPath !== "none") {
    const fromInset = paintClipRectFromInset(clipPath, parentRect);
    if (fromInset) {
      return fromInset;
    }
  }
  return paintClipRectFromLegacyClip(style.clip || "", style.position || "static", parentRect);
}

/**
 * True when an ancestor clips this element's border box to a near-zero visible area
 * (height:0 / width:0 / tiny overflow:hidden|clip containers, clip-path inset, legacy clip).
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
    const pr = parent.getBoundingClientRect();
    const parentRect: ClientRectLike = {
      top: pr.top,
      right: pr.right,
      bottom: pr.bottom,
      left: pr.left,
      width: pr.width,
      height: pr.height,
    };
    if (ancestorOverflowClips(style) && overlapBelowFillThreshold(rect, parentRect)) {
      return true;
    }
    const paintClip = ancestorPaintClipRect(style, parentRect);
    if (paintClip && overlapBelowFillThreshold(rect, paintClip)) {
      return true;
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

/** True when no ancestor (or the element) is `display:none` / `visibility:hidden` / hidden / aria-hidden / inert. */
export function isStyleVisible(el: Element): boolean {
  const view = el.ownerDocument?.defaultView;
  let cursor: Element | null = el;
  while (cursor) {
    if (
      cursor.hasAttribute("hidden") ||
      cursor.getAttribute("aria-hidden") === "true" ||
      cursor.hasAttribute("inert")
    ) {
      return false;
    }
    const style = view?.getComputedStyle(cursor);
    if (style && (style.display === "none" || style.visibility === "hidden")) {
      return false;
    }
    cursor = cursor.parentElement;
  }
  return true;
}

function documentHasLayout(doc: Document): boolean {
  try {
    return (
      doc.documentElement.getClientRects().length > 0 ||
      (doc.body?.getClientRects().length ?? 0) > 0
    );
  } catch {
    return false;
  }
}

/**
 * Whether a field counts toward password position / count in its active form.
 * Uses {@link isElementVisiblyFillable}; when the document exposes no layout at all
 * (headless DOM without geometry), falls back to style-only visibility so
 * `display:none` decoys are still excluded.
 */
export function isFieldInActiveLayout(el: HTMLInputElement): boolean {
  if (el.type.toLowerCase() === "hidden" || el.disabled) {
    return false;
  }
  if (isElementVisiblyFillable(el, { allowReadonly: true })) {
    return true;
  }
  if (el.getClientRects().length > 0 || documentHasLayout(el.ownerDocument)) {
    return false;
  }
  return isStyleVisible(el);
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
