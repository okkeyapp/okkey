import {
  formatKeyFieldAddressCopyValue,
  type KeyFieldAddressValue,
} from "@okkey/ui/lib/key-field-address";
import { resolveCountryAutofillValue } from "@okkey/ui/lib/key-field-countries";
import { splitPersonFullName } from "@okkey/vault/item-autofill-extract";

import {
  attrBlob,
  classifyAutofillInput,
  classifyLoginInput as classifyLoginInputImpl,
  collectInputHints,
  isBackupOrRecoveryCodeField,
  queryAutofillInputs,
  resolveFocusedAutofillKind,
  tokenizeHintText,
  type AutofillFieldKind,
  type AutofillInputHints,
} from "./autofillFieldClassify.ts";
import {
  NON_OTP_CODE_HINT,
  OTP_HINT,
  OTP_WEAK_TOKEN,
  SEGMENTED_OTP_MAX_FIELDS,
  SEGMENTED_OTP_MIN_FIELDS,
} from "./autofillDictionaries.ts";
import {
  assertFrameFillAllowed,
  assertSameOriginFillAllowed,
  isElementVisiblyFillable,
  resolveLogicalAutofillInputs,
  type FrameFillGateOptions,
} from "./autofillDomLayers.ts";
import {
  detectFormTypeForRoot,
  isCurrentPasswordField,
  resolvePasswordFieldRole,
  type AutofillFormType,
  type PasswordFieldRole,
} from "./autofillFormDetect.ts";

export type LoginFieldKind = "username" | "password" | "otp";

export {
  classifyAutofillInput,
  collectInputHints,
  collectPageFieldKinds,
  queryAutofillInputs,
  suggestionFieldKindsForFocus,
  type AutofillFieldKind,
  type AutofillInputHints,
} from "./autofillFieldClassify.ts";

export {
  extractAutofillFieldGroups,
  isElementVisiblyFillable,
  isForeignOriginFrame,
  assertFrameFillAllowed,
  assertSameOriginFillAllowed,
  resolveLogicalAutofillInputs,
  type FrameFillGateOptions,
} from "./autofillDomLayers.ts";

export { SEGMENTED_OTP_MIN_FIELDS, SEGMENTED_OTP_MAX_FIELDS } from "./autofillDictionaries.ts";

export function classifyLoginInput(input: AutofillInputHints): LoginFieldKind | null {
  return classifyLoginInputImpl(input);
}

export function isVisibleFillableElement(
  el: HTMLInputElement | HTMLTextAreaElement,
  options?: { allowZeroOpacityParent?: boolean; allowReadonly?: boolean },
): boolean {
  return isElementVisiblyFillable(el, options);
}

/**
 * Whether multi-step autofill may continue into this focused password/OTP field.
 * Requires a visibly fillable target; optional trusted-focus gate for focus-driven continue.
 */
export function shouldContinueMultiStepFillOnFocus(
  input: HTMLInputElement,
  options?: { focusTrusted?: boolean },
): boolean {
  if (options?.focusTrusted === false) {
    return false;
  }
  // allowReadonly: native-autocomplete suppress may briefly set readOnly on focus.
  return isElementVisiblyFillable(input, { allowReadonly: true });
}

function isSingleDigitOtpCandidate(input: HTMLInputElement): boolean {
  if (input.maxLength !== 1) {
    return false;
  }
  const hints = collectInputHints(input);
  if (isBackupOrRecoveryCodeField(hints)) {
    return false;
  }
  const type = input.type.toLowerCase();
  if (type !== "text" && type !== "tel" && type !== "number" && type !== "password") {
    return false;
  }
  if (input.inputMode === "numeric" || input.inputMode === "decimal") {
    return true;
  }
  const pattern = input.getAttribute("pattern") ?? "";
  if (pattern === "\\d" || pattern === "[0-9]" || pattern === "[0-9]*") {
    return true;
  }
  return OTP_HINT.test(attrBlob(hints));
}

/**
 * Collect adjacent maxlength=1 boxes under the same parent.
 * Length bounds come from owned segmented-OTP fixtures (see SEGMENTED_OTP_*).
 */
function collectDigitOtpGroups(inputs: HTMLInputElement[]): HTMLInputElement[] {
  const byParent = new Map<ParentNode, HTMLInputElement[]>();
  for (const input of inputs) {
    if (!isSingleDigitOtpCandidate(input)) {
      continue;
    }
    const parent = input.parentElement;
    if (!parent) {
      continue;
    }
    const list = byParent.get(parent) ?? [];
    list.push(input);
    byParent.set(parent, list);
  }
  const found: HTMLInputElement[] = [];
  for (const group of byParent.values()) {
    if (
      group.length >= SEGMENTED_OTP_MIN_FIELDS &&
      group.length <= SEGMENTED_OTP_MAX_FIELDS
    ) {
      found.push(...group);
    }
  }
  return found;
}

/** True when the input is one cell of a segmented OTP group (fixture-derived N). */
export function isSegmentedOtpDigitInput(
  input: HTMLInputElement,
  root?: ParentNode,
): boolean {
  const scope = root ?? input.ownerDocument;
  const nodes = listLoginInputNodes(scope);
  const candidates = nodes.filter(
    (node) => isVisibleFillableElement(node) || isSingleDigitOtpCandidate(node),
  );
  return collectDigitOtpGroups(candidates).includes(input);
}

/**
 * Resolve focused field kind for overlay / query, including segmented OTP groups.
 * OTP digits must never be treated as username/password for suggestions or fill.
 */
export function resolveAutofillKindForElement(
  input: HTMLInputElement,
  pageUrl?: string,
): AutofillFieldKind | null {
  const fields = findLoginFields(input.ownerDocument);
  if (fields.otp.includes(input)) {
    return "otp";
  }
  return resolveFocusedAutofillKind(collectInputHints(input), pageUrl);
}

/**
 * Login.username fill priority (BW LOGIN_IDENTIFIER_PRIORITY): username > email > phone.
 * Lower number = higher priority.
 */
export function loginIdentifierPriorityFromHints(hints: AutofillInputHints): number {
  const ac = (hints.autocomplete ?? "").toLowerCase();
  const kind = classifyAutofillInput(hints);
  const acParts = ac.split(/\s+/).map((p) => p.trim());
  const hasAc = (token: string) =>
    acParts.some((p) => p === token || p.endsWith(`-${token}`) || p.startsWith(`${token}-`));
  if (kind === "username" || hasAc("username")) {
    return 0;
  }
  if (kind === "email" || hasAc("email") || (hints.type || "").toLowerCase() === "email") {
    return 1;
  }
  if (kind === "tel" || hasAc("tel") || (hints.type || "").toLowerCase() === "tel") {
    return 2;
  }
  return 3;
}

export function loginIdentifierPriority(el: HTMLInputElement): number {
  return loginIdentifierPriorityFromHints(collectInputHints(el));
}

/** Prefer highest-priority identifier fields; skip lower tiers when a better one exists. */
export function pickLoginIdentifierFields(usernameFields: HTMLInputElement[]): HTMLInputElement[] {
  if (usernameFields.length <= 1) {
    return usernameFields;
  }
  let best = 3;
  for (const el of usernameFields) {
    best = Math.min(best, loginIdentifierPriority(el));
  }
  return usernameFields.filter((el) => loginIdentifierPriority(el) === best);
}

export type FindLoginFieldsOptions = {
  /**
   * When false, only light-DOM `input` nodes (no open-shadow walk).
   * Use on submit/capture so persist can race a full-page redirect.
   */
  includeOpenShadow?: boolean;
};

function listLoginInputNodes(
  root: ParentNode,
  options?: FindLoginFieldsOptions,
): HTMLInputElement[] {
  if (options?.includeOpenShadow === false) {
    try {
      return Array.from(root.querySelectorAll("input")).filter(
        (el): el is HTMLInputElement => el instanceof HTMLInputElement,
      );
    } catch {
      return [];
    }
  }
  return queryAutofillInputs(root);
}

export function findLoginFields(
  root: ParentNode,
  options?: FindLoginFieldsOptions,
): {
  username: HTMLInputElement[];
  password: HTMLInputElement[];
  otp: HTMLInputElement[];
} {
  const username: HTMLInputElement[] = [];
  const password: HTMLInputElement[] = [];
  const otp: HTMLInputElement[] = [];
  const nodes = listLoginInputNodes(root, options);
  const classified = new Set<HTMLInputElement>();

  // Prefer multi-box OTP groups first so type=password digit boxes never get password fill.
  const digitGroup = collectDigitOtpGroups(
    nodes.filter((node) => isVisibleFillableElement(node)),
  );
  if (digitGroup.length >= SEGMENTED_OTP_MIN_FIELDS) {
    for (const node of digitGroup) {
      otp.push(node);
      classified.add(node);
    }
  }

  for (const node of nodes) {
    if (!isVisibleFillableElement(node) || classified.has(node)) {
      continue;
    }
    const hints = collectInputHints(node);
    const kind = classifyLoginInput(hints);
    if (kind === "username") {
      username.push(node);
      classified.add(node);
    } else if (kind === "password") {
      password.push(node);
      classified.add(node);
    } else if (kind === "otp") {
      otp.push(node);
      classified.add(node);
    }
  }
  return { username, password, otp };
}

/** Anchor toggle/panel to the first OTP digit when focusing a multi-box group. */
export function resolveAutofillAnchorInput(active: HTMLInputElement): HTMLInputElement {
  const doc = active.ownerDocument;
  if (!doc) {
    return active;
  }
  const fields = findLoginFields(doc);
  if (fields.otp.length > 1 && fields.otp.includes(active)) {
    return fields.otp[0] ?? active;
  }
  return active;
}

/** Duck-typed INPUT — Firefox content-script Xrays can fail `instanceof HTMLInputElement`. */
export function isDomHtmlInputElement(el: unknown): el is HTMLInputElement {
  if (!el || typeof el !== "object") {
    return false;
  }
  if (el instanceof HTMLInputElement) {
    return true;
  }
  const tag = (el as { tagName?: string }).tagName;
  return typeof tag === "string" && tag.toUpperCase() === "INPUT";
}

function isDomTextAreaElement(el: unknown): el is HTMLTextAreaElement {
  if (!el || typeof el !== "object") {
    return false;
  }
  if (el instanceof HTMLTextAreaElement) {
    return true;
  }
  const tag = (el as { tagName?: string }).tagName;
  return typeof tag === "string" && tag.toUpperCase() === "TEXTAREA";
}

/**
 * Open (or same-tree) shadow root detection without relying on `instanceof ShadowRoot`,
 * which fails across Firefox Xray realms for page shadow trees.
 */
export function isAutofillShadowRoot(node: unknown): node is ShadowRoot {
  if (!node || typeof node !== "object") {
    return false;
  }
  if (typeof ShadowRoot !== "undefined" && node instanceof ShadowRoot) {
    return true;
  }
  const candidate = node as { nodeType?: number; host?: { nodeType?: number } | null };
  // DocumentFragment nodeType 11 + host element ⇒ ShadowRoot.
  return candidate.nodeType === 11 && candidate.host != null && candidate.host.nodeType === 1;
}

function nativeValueSetter(el: HTMLInputElement | HTMLTextAreaElement): ((v: string) => void) | undefined {
  // Prefer the page realm's prototype (ownerDocument.defaultView) so setters notify
  // framework listeners the same way a user edit would — important inside open shadow.
  const view = el.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
  const useTextArea = isDomTextAreaElement(el);
  const proto = useTextArea
    ? (view?.HTMLTextAreaElement?.prototype ?? HTMLTextAreaElement.prototype)
    : (view?.HTMLInputElement?.prototype ?? HTMLInputElement.prototype);
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  return desc?.set
    ? (value) => {
        desc.set!.call(el, value);
      }
    : undefined;
}

/** Digits-only view of a string (card / exp / cvc comparisons). */
export function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

/**
 * Apply a maska-style pattern (`#` = digit, other chars = literals) to a raw value.
 * Example: `#### ####` + `41111111` → `4111 1111`; `##/##` + `12/30` → `12/30`.
 */
export function applySimpleMaska(value: string, mask: string): string {
  const digits = digitsOnly(value);
  if (!mask || !mask.includes("#")) {
    return value;
  }
  let digitIndex = 0;
  let out = "";
  for (const ch of mask) {
    if (digitIndex >= digits.length) {
      break;
    }
    if (ch === "#") {
      out += digits[digitIndex]!;
      digitIndex += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/** Prefer data-maska / data-mask formatting when the page uses maska (Robokassa, etc.). */
export function resolveFillValueForInput(
  el: Pick<Element, "getAttribute"> | HTMLInputElement | HTMLTextAreaElement,
  value: string,
): string {
  const mask =
    typeof el.getAttribute === "function"
      ? (el.getAttribute("data-maska") ?? el.getAttribute("data-mask") ?? "")
      : "";
  if (mask.includes("#")) {
    return applySimpleMaska(value, mask);
  }
  return value;
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const set = nativeValueSetter(el);
  if (set) {
    set(value);
  } else {
    el.value = value;
  }
}

function dispatchFillEvents(el: HTMLInputElement | HTMLTextAreaElement, value: string, inputType: string): void {
  try {
    el.dispatchEvent(
      new InputEvent("beforeinput", {
        bubbles: true,
        composed: true,
        cancelable: true,
        inputType,
        data: value,
      }),
    );
  } catch {
    /* older engines may lack beforeinput InputEvent fields */
  }
  try {
    el.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        composed: true,
        inputType,
        data: value,
      }),
    );
  } catch {
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  }
  // composed: true so open-shadow hosts / light-DOM listeners see the fill.
  el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

/**
 * Write a value into a page input the way controlled / maska fields expect:
 * native value setter + beforeinput/input (insertFromPaste), with char-by-char fallback.
 * Do not focus: focusing re-opens the suggestion dropdown.
 */
export function fillInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const next = resolveFillValueForInput(el, value);
  if (!next) {
    return;
  }
  // Exact match only — digits-equal but unformatted still needs maska spacing (e.g. #### ####).
  if (el.value === next) {
    return;
  }

  if (el.value) {
    setInputValue(el, "");
    dispatchFillEvents(el, "", "deleteContentBackward");
  }

  setInputValue(el, next);
  dispatchFillEvents(el, next, "insertFromPaste");

  // Maska / Vue sometimes ignore bulk paste — type the formatted value instead.
  if (digitsOnly(el.value) !== digitsOnly(next)) {
    setInputValue(el, "");
    dispatchFillEvents(el, "", "deleteContentBackward");
    let built = "";
    for (const ch of next) {
      built += ch;
      setInputValue(el, built);
      dispatchFillEvents(el, ch, "insertText");
    }
  }
}

/** Split a TOTP string across OTP inputs (1 digit per box when multi-box). */
export function otpValuesForFields(totp: string, fieldCount: number, maxLengths: number[]): string[] {
  if (fieldCount <= 0 || !totp) {
    return [];
  }
  const digitBoxes =
    fieldCount > 1 &&
    (maxLengths.every((max) => max === 1) || fieldCount === totp.length);
  if (digitBoxes) {
    return Array.from({ length: fieldCount }, (_, i) => totp.charAt(i) || "");
  }
  return Array.from({ length: fieldCount }, () => totp);
}

function fillOtpFields(
  otpFields: HTMLInputElement[],
  totp: string,
  options?: Pick<AutofillFillTargetOptions, "onlyEmpty" | "forceFill">,
): void {
  if (otpFields.length === 0 || !totp) {
    return;
  }
  const values = otpValuesForFields(
    totp,
    otpFields.length,
    otpFields.map((el) => el.maxLength),
  );
  for (let i = 0; i < otpFields.length; i += 1) {
    const el = otpFields[i];
    const value = values[i];
    if (!el || value === undefined) {
      continue;
    }
    if (shouldSkipNonEmptyField(el, options)) {
      continue;
    }
    fillInputValue(el, value);
  }
}

export type FillLoginFormOptions = Pick<AutofillFillTargetOptions, "onlyEmpty" | "forceFill"> &
  FrameFillGateOptions & {
    /**
     * When true (change-password current field), only write the vault password into
     * current-password role fields — never into new/confirm generator fields.
     */
    currentPasswordOnly?: boolean;
    /**
     * Explicit user selection of a saved login: overwrite already-filled username and
     * password target fields. OTP, confirm/new-password and non-visible fields keep
     * their usual skip rules.
     */
    overwriteLoginFields?: boolean;
  };

/** Options used for the username/password target checks (ignores onlyEmpty when overwriting). */
function loginTargetOptions(options?: FillLoginFormOptions): FillLoginFormOptions | undefined {
  return options?.overwriteLoginFields ? { ...options, onlyEmpty: false } : options;
}

/**
 * Fill scope for the focused field: open shadow root (same tree the detector used),
 * else the owning `<form>`, else the document. Never re-resolve via light-DOM-only
 * `document.querySelector` — shadow inputs are invisible to that API.
 */
export function resolveAutofillFillRoot(
  active?: HTMLInputElement | HTMLTextAreaElement | null,
  fallback: ParentNode = typeof document !== "undefined" ? document : (undefined as unknown as ParentNode),
): ParentNode {
  if (!active) {
    return fallback;
  }
  try {
    const rootNode = typeof active.getRootNode === "function" ? active.getRootNode() : null;
    if (isAutofillShadowRoot(rootNode)) {
      return rootNode;
    }
  } catch {
    /* ignore */
  }
  try {
    if (isDomHtmlInputElement(active) && active.form) {
      return active.form;
    }
  } catch {
    /* ignore */
  }
  return active.ownerDocument ?? fallback;
}

function isConnectedFillableTarget(el: HTMLInputElement): boolean {
  try {
    return Boolean(el.isConnected);
  } catch {
    return false;
  }
}

/** True when `el` shares the focused field's open shadow / document tree. */
function isSameFillTreeAsForce(
  el: HTMLInputElement,
  force: HTMLInputElement | HTMLTextAreaElement | null | undefined,
): boolean {
  if (!isDomHtmlInputElement(force) || !isConnectedFillableTarget(el)) {
    return false;
  }
  try {
    return force.getRootNode() === el.getRootNode();
  } catch {
    return false;
  }
}

function mayFillLoginTarget(
  el: HTMLInputElement,
  kind: "username" | "password",
  options?: FillLoginFormOptions,
): boolean {
  const force = options?.forceFill;
  // When forceFill points at a non-visible field, refuse the entire fill so
  // neither that target nor sibling visible fields receive values.
  if (
    isDomHtmlInputElement(force) &&
    !isElementVisiblyFillable(force, { allowReadonly: true })
  ) {
    return false;
  }
  if (isAutofillTargetElement(el, kind, loginTargetOptions(options))) {
    return true;
  }
  // Open-shadow / focus races: keep filling the focused ref and its same-tree siblings.
  // Companions must still be visibly fillable.
  if (!isConnectedFillableTarget(el)) {
    return false;
  }
  if (!isElementVisiblyFillable(el, { allowReadonly: true })) {
    return false;
  }
  return force === el || isSameFillTreeAsForce(el, force);
}

function pushUniqueLoginField(
  list: HTMLInputElement[],
  el: HTMLInputElement,
): void {
  if (!list.includes(el)) {
    list.push(el);
  }
}

/**
 * Merge the focused field and its same open-shadow / form siblings into login
 * target lists. Uses the live element references (not light-DOM querySelector).
 * When the HTML parser left a password outside the closed `<form>`, logical
 * grouping also pulls that nearby orphan companion (never search fields).
 */
function mergeForceTreeLoginFields(
  fields: {
    username: HTMLInputElement[];
    password: HTMLInputElement[];
    otp: HTMLInputElement[];
  },
  force: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  root: ParentNode,
): void {
  if (!isDomHtmlInputElement(force) || !isConnectedFillableTarget(force)) {
    return;
  }
  const scope = resolveAutofillFillRoot(force, root);
  // queryAutofillInputs walks nested open shadows under scope; when scope is already
  // the open shadow root, querySelectorAll finds #su/#sp directly.
  const scopedInputs = queryAutofillInputs(scope);
  const logicalInputs = resolveLogicalAutofillInputs(force);
  const merged = new Set<HTMLInputElement>([
    ...(scopedInputs.length > 0 ? scopedInputs : [force]),
    ...logicalInputs,
  ]);
  const candidates = merged.size > 0 ? Array.from(merged) : [force];
  for (const el of candidates) {
    if (!isDomHtmlInputElement(el) || !isConnectedFillableTarget(el)) {
      continue;
    }
    if (isTypeHiddenInput(el) || el.disabled) {
      continue;
    }
    // Focused ref may be briefly readOnly (native-autocomplete suppress) — still fill it.
    // Siblings must be visibly fillable and not readOnly honeypots.
    if (el !== force && (isDisabledOrReadonly(el) || !isVisibleFillableElement(el))) {
      continue;
    }
    const kind = classifyLoginInput(collectInputHints(el));
    if (kind === "username") {
      pushUniqueLoginField(fields.username, el);
    } else if (kind === "password") {
      pushUniqueLoginField(fields.password, el);
    } else if (kind === "otp") {
      pushUniqueLoginField(fields.otp, el);
    } else if (el === force) {
      // Focused field with ambiguous hints — still treat as username/password by type.
      const type = (el.type || "").toLowerCase();
      if (type === "password") {
        pushUniqueLoginField(fields.password, el);
      } else {
        pushUniqueLoginField(fields.username, el);
      }
    }
  }
}

function safeFillInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  try {
    fillInputValue(el, value);
  } catch {
    // Last resort: direct assign so open-shadow fields still receive the vault value.
    try {
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    } catch {
      /* ignore */
    }
  }
}

export function fillLoginForm(
  root: ParentNode,
  payload: { username: string; password: string; totp?: string },
  options?: FillLoginFormOptions,
): void {
  // Cross-origin iframe: only when credentials were matched to this frame's origin.
  const doc =
    root instanceof Document
      ? root
      : ((root as Node).ownerDocument ??
        (isAutofillShadowRoot(root) ? root.host?.ownerDocument : null));
  const win = doc?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
  if (
    !assertFrameFillAllowed(win, {
      credentialMatchedToFrameOrigin: options?.credentialMatchedToFrameOrigin,
    })
  ) {
    return;
  }

  const fields = findLoginFields(root);
  // Ensure the focused element (same reference the overlay used) and its open-shadow
  // siblings are in the target lists — never depend on light-DOM document.querySelector.
  const force = options?.forceFill;
  mergeForceTreeLoginFields(fields, force, root);

  // OTP first — never let password fill touch OTP digit / one-time-code boxes.
  if (payload.totp) {
    fillOtpFields(fields.otp, payload.totp, options);
  }
  if (payload.username) {
    for (const el of pickLoginIdentifierFields(fields.username)) {
      if (shouldSkipNonEmptyField(el, loginTargetOptions(options))) {
        continue;
      }
      if (!mayFillLoginTarget(el, "username", options)) {
        continue;
      }
      safeFillInputValue(el, payload.username);
    }
  }
  if (payload.password) {
    // Security: never put a vault password into an OTP field.
    const otpSet = new Set(fields.otp);
    const passwordTargets = fields.password.filter((el) => !otpSet.has(el));
    const passwordHints = passwordTargets.map((el) => collectInputHints(el));
    const roles = passwordTargets.map((el, index) => ({
      el,
      role: resolvePasswordFieldRole(collectInputHints(el), passwordHints, {
        passwordIndex: index,
        passwordCount: passwordTargets.length,
      }),
    }));
    const hasDistinctCurrent = roles.some((entry) => entry.role === "current");
    const focusedIsCurrent =
      Boolean(options?.currentPasswordOnly) ||
      (isDomHtmlInputElement(force) &&
        isCurrentPasswordField(collectInputHints(force), passwordHints));

    for (const { el, role } of roles) {
      const kind = classifyLoginInput(collectInputHints(el));
      if (kind === "otp") {
        continue;
      }
      if (focusedIsCurrent) {
        // Change-password: only the focused current-password field gets the saved login.
        if (isDomHtmlInputElement(force)) {
          if (el !== force) {
            continue;
          }
        } else if (!isCurrentPasswordField(collectInputHints(el), passwordHints)) {
          continue;
        }
      } else {
        // Never write the vault password into confirm fields.
        if (role === "confirm") {
          continue;
        }
        // Skip new-password when a current field exists or the form has multiple
        // password roles (change/register). Sole new-password (Shopify login) still fills.
        if (role === "new" && (hasDistinctCurrent || passwordTargets.length > 1)) {
          continue;
        }
      }
      if (shouldSkipNonEmptyField(el, loginTargetOptions(options))) {
        continue;
      }
      if (!mayFillLoginTarget(el, "password", options)) {
        continue;
      }
      safeFillInputValue(el, payload.password);
    }
  }
}

const CREDIT_CARD_FIELD_KINDS = new Set([
  "cc-number",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
  "cc-csc",
  "cc-name",
]);

function isDisabledOrReadonly(el: HTMLInputElement | HTMLTextAreaElement): boolean {
  return el.disabled || el.readOnly;
}

function isTypeHiddenInput(el: HTMLInputElement): boolean {
  return el.type.toLowerCase() === "hidden";
}

export type AutofillFillTargetOptions = {
  /** Fill cc-* inputs even when currently not visible (display:none wrapper). */
  allowHiddenCreditCard?: boolean;
  /** Skip inputs that already have a non-empty value (unless {@link forceFill}). */
  onlyEmpty?: boolean;
  /** Always overwrite this element even when {@link onlyEmpty} (focused page field). */
  forceFill?: HTMLInputElement | HTMLTextAreaElement | null;
};

function shouldSkipNonEmptyField(
  el: HTMLInputElement | HTMLTextAreaElement,
  options?: Pick<AutofillFillTargetOptions, "onlyEmpty" | "forceFill">,
): boolean {
  if (!options?.onlyEmpty) {
    return false;
  }
  if (options.forceFill === el) {
    return false;
  }
  return el.value.trim().length > 0;
}

/**
 * Whether an input may receive autofill.
 * Credit-card fields on Robokassa-like checkouts often live in `display:none` wrappers
 * until the number is entered — still fill them when present in the DOM.
 */
export function isAutofillTargetElement(
  el: HTMLInputElement,
  kind: string | null,
  options?: AutofillFillTargetOptions,
): boolean {
  if (isTypeHiddenInput(el) || isDisabledOrReadonly(el)) {
    return false;
  }
  if (shouldSkipNonEmptyField(el, options)) {
    return false;
  }
  const allowHiddenCc =
    Boolean(options?.allowHiddenCreditCard) && kind != null && CREDIT_CARD_FIELD_KINDS.has(kind);
  if (allowHiddenCc) {
    return true;
  }
  return isVisibleFillableElement(el);
}

const ADDRESS_FILL_KINDS = new Set([
  "address",
  "street-address",
  "address-house",
  "address-apartment",
  "address-level1",
  "address-level2",
  "postal-code",
  "country",
]);

/** Prefer page lang, then navigator — used for one-line address autofill. */
export function resolvePageAddressLocale(doc: Document = document): string {
  const lang = doc.documentElement.lang?.trim() || navigator.language?.trim() || "en";
  return lang;
}

/**
 * Rebuild `values.address` from structured parts using the page/UI locale.
 * Structured street/city/… keys stay unchanged for multi-field fill.
 */
export function applyPageLocaleAddressFormat(
  values: Partial<Record<string, string>>,
  locale?: string,
): Partial<Record<string, string>> {
  const address: KeyFieldAddressValue = {
    apartment: values["address-apartment"] ?? "",
    house: values["address-house"] ?? "",
    street: values["street-address"] ?? "",
    city: values["address-level2"] ?? "",
    state: values["address-level1"] ?? "",
    postalCode: values["postal-code"] ?? "",
    country: values.country ?? "",
  };
  const hasPart = [
    address.apartment,
    address.house,
    address.street,
    address.city,
    address.state,
    address.postalCode,
    address.country,
  ].some((part) => part.trim().length > 0);
  if (!hasPart) {
    return values;
  }
  try {
    const formatted = formatKeyFieldAddressCopyValue(address, locale || resolvePageAddressLocale());
    if (!formatted) {
      return values;
    }
    return { ...values, address: formatted };
  } catch {
    // Free-text country (e.g. passport issuing country "Russia") must never abort fill.
    return values;
  }
}

/**
 * True when a stored name part looks like a full person name (FIO) rather than a
 * single given / family / additional token — e.g. first-name mistakenly holds
 * «Petr Sergeevich Sidorov».
 */
export function looksLikeFullPersonName(
  value: string,
  values?: Partial<Record<string, string>>,
): boolean {
  const trimmed = value.trim();
  if (!trimmed || !/\s/.test(trimmed)) {
    return false;
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length >= 3) {
    return true;
  }
  const full = (values?.name ?? "").trim();
  if (full && trimmed === full) {
    return true;
  }
  const family = (values?.["family-name"] ?? "").trim();
  if (family && trimmed !== family && trimmed.toLowerCase().includes(family.toLowerCase())) {
    return true;
  }
  return false;
}

/** Resolve given / family / additional for page fields — never fill given-name with full FIO. */
export function resolvePersonNamePartForKind(
  kind: "given-name" | "family-name" | "additional-name",
  values: Partial<Record<string, string>>,
): string {
  const direct = (values[kind] ?? "").trim();
  const full = (values.name ?? "").trim();
  if (direct && !looksLikeFullPersonName(direct, values)) {
    return direct;
  }
  const splitSource = looksLikeFullPersonName(direct, values) ? direct : full;
  const split = splitPersonFullName(splitSource);
  if (kind === "given-name") {
    return split.given || "";
  }
  if (kind === "family-name") {
    return split.family || (!looksLikeFullPersonName(direct, values) ? direct : "") || "";
  }
  return split.additional || (!looksLikeFullPersonName(direct, values) ? direct : "") || "";
}

/** Parse vault `cc-exp` (`12/28`, `12 / 2028`, `12-28`) into month + year parts. */
export function parseCardExpiryParts(raw: string): { month: string; year: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const match = trimmed.match(/^(\d{1,2})\s*[/\-.\s]\s*(\d{2}|\d{4})$/);
  if (match) {
    return { month: match[1]!.padStart(2, "0"), year: match[2]! };
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 4) {
    return { month: digits.slice(0, 2), year: digits.slice(2) };
  }
  if (digits.length === 6) {
    return { month: digits.slice(0, 2), year: digits.slice(2) };
  }
  return null;
}

/** Adapt expiry year to the target input (maxLength / placeholder / select options). */
export function formatCardExpiryYearForInput(
  year: string,
  el?: HTMLInputElement | HTMLTextAreaElement | null,
): string {
  const raw = year.trim();
  if (!raw) {
    return "";
  }
  const two = raw.slice(-2);
  const four = raw.length === 2 ? `20${raw}` : raw.length === 4 ? raw : two;
  const maxLen = el && "maxLength" in el ? el.maxLength : -1;
  if (maxLen === 2) {
    return two;
  }
  if (maxLen === 4) {
    return four;
  }
  const placeholder = (el?.placeholder || "").toLowerCase();
  if (/yyyy|гггг/.test(placeholder)) {
    return four;
  }
  if (/yy|гг/.test(placeholder)) {
    return two;
  }
  if (el && "options" in el) {
    const options = Array.from((el as HTMLSelectElement).options).map((opt) => opt.value || opt.text);
    if (options.some((opt) => opt === four || opt.endsWith(four))) {
      return four;
    }
    if (options.some((opt) => opt === two || opt.endsWith(two))) {
      return two;
    }
  }
  return raw.length <= 2 ? two : four;
}

function resolveAutofillValueForKind(
  kind: string,
  values: Partial<Record<string, string>>,
  options?: { useFormattedAddress?: boolean; target?: HTMLInputElement | HTMLTextAreaElement | null },
): string {
  if (
    options?.useFormattedAddress &&
    (kind === "address" || kind === "street-address")
  ) {
    const formatted = values.address?.trim() || "";
    if (formatted) {
      return formatted;
    }
  }

  let value = values[kind] ?? "";
  if (!value && kind === "address") {
    value = values.address || values["street-address"] || "";
  }
  if (!value && kind === "email") {
    // Email field: prefer email; do not push nickname into email inputs.
    value = values.email || "";
  }
  if (!value && kind === "username") {
    // Prefer nickname (mapped to username) over email; DB items store db-username.
    value = values.username || values["db-username"] || values.email || values.tel || "";
  }
  if (!value && kind === "db-username") {
    value = values["db-username"] || values.username || "";
  }
  if (!value && kind === "tel") {
    value = values.tel || "";
  }
  if (!value && kind === "name") {
    // autocomplete=name / full-name: prefer vault full-name, else join first + middle + last.
    value =
      values.name ||
      [values["given-name"], values["additional-name"], values["family-name"]]
        .filter(Boolean)
        .join(" ")
        .trim();
  }
  if (kind === "given-name" || kind === "family-name" || kind === "additional-name") {
    value = resolvePersonNamePartForKind(kind, values);
  }
  if (kind === "cc-exp") {
    // autocomplete=cc-exp / single MM/YY field — always the combined vault value.
    // Never infer month/year from placeholder "MM/YY" (that used to yield year-only "28").
    value = values["cc-exp"] || value;
  } else if (kind === "cc-exp-month" || kind === "cc-exp-year") {
    const combined = values["cc-exp"] || "";
    const parts = parseCardExpiryParts(combined || values[kind] || "");
    const target = options?.target ?? null;
    if (kind === "cc-exp-month") {
      value = parts?.month || values["cc-exp-month"] || "";
    } else {
      value = formatCardExpiryYearForInput(parts?.year || values["cc-exp-year"] || "", target);
    }
  }
  if (kind === "country" && value) {
    const optionLabels =
      options?.target && "options" in options.target
        ? Array.from((options.target as HTMLSelectElement).options).map(
            (opt) => opt.text || opt.value,
          )
        : undefined;
    value = resolveCountryAutofillValue(value, resolvePageAddressLocale(), optionLabels);
  }
  return value;
}

export type FillAutofillValuesOptions = AutofillFillTargetOptions & FrameFillGateOptions;

/**
 * Fill page inputs from a semantic value map (personal / card / bank / …).
 * Login username/password/otp should go through {@link fillLoginForm} when category is login.
 *
 * Address: separate street/city/state/zip/country/house/apt fields get structured values;
 * a single address / street-address field on the page gets the locale-formatted one-liner.
 */
export function fillAutofillValues(
  root: ParentNode,
  values: Partial<Record<string, string>>,
  options?: FillAutofillValuesOptions,
): number {
  const doc = root instanceof Document ? root : (root as Node).ownerDocument;
  const win = doc?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
  if (
    !assertFrameFillAllowed(win, {
      credentialMatchedToFrameOrigin: options?.credentialMatchedToFrameOrigin,
    })
  ) {
    return 0;
  }

  let filled = 0;
  const nodes = queryAutofillInputs(root);
  const addressKindsOnPage = new Set<string>();
  for (const node of nodes) {
    const kind = classifyAutofillInput(collectInputHints(node));
    if (kind && ADDRESS_FILL_KINDS.has(kind) && isAutofillTargetElement(node, kind, options)) {
      addressKindsOnPage.add(kind);
    }
  }
  const soleAddressKind =
    addressKindsOnPage.size === 1 ? [...addressKindsOnPage][0] : undefined;
  const useFormattedAddress =
    soleAddressKind === "address" || soleAddressKind === "street-address";

  for (const node of nodes) {
    try {
      const kind = classifyAutofillInput(collectInputHints(node));
      if (!kind) {
        continue;
      }
      if (!isAutofillTargetElement(node, kind, options)) {
        continue;
      }
      const value = resolveAutofillValueForKind(kind, values, {
        useFormattedAddress,
        target: node,
      });
      if (!value) {
        continue;
      }
      const before = node.value;
      fillInputValue(node, value);
      if (node.value !== before && node.value.length > 0) {
        filled += 1;
      } else if (node.value === value && value.length > 0) {
        filled += 1;
      } else if (digitsOnly(node.value) === digitsOnly(value) && digitsOnly(value).length > 0) {
        filled += 1;
      }
    } catch {
      // One bad field (e.g. free-text country) must never abort the rest of the fill.
    }
  }
  return filled;
}

export type WatchAutofillFillOptions = {
  timeoutMs?: number;
  /** Semantic kinds to keep trying (default: credit-card). */
  kinds?: readonly string[];
};

/**
 * After filling a card number, exp/cvc often mount or become visible.
 * Keep applying remaining values for a short window (empty targets only).
 */
export function watchAndFillAutofillValues(
  root: ParentNode,
  values: Partial<Record<string, string>>,
  options?: WatchAutofillFillOptions,
): () => void {
  const timeoutMs = options?.timeoutMs ?? 10_000;
  const kindFilter = new Set(
    options?.kinds ?? ["cc-number", "cc-exp", "cc-exp-month", "cc-exp-year", "cc-csc", "cc-name"],
  );
  const filteredValues: Partial<Record<string, string>> = {};
  for (const [key, value] of Object.entries(values)) {
    if (kindFilter.has(key) && value) {
      filteredValues[key] = value;
    }
  }

  const tryFill = (): number =>
    fillAutofillValues(root, filteredValues, {
      allowHiddenCreditCard: true,
      onlyEmpty: true,
    });

  tryFill();

  const observeTarget =
    root instanceof Document
      ? root.documentElement
      : root instanceof Element
        ? root
        : null;
  if (!observeTarget) {
    return () => undefined;
  }

  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const observer = new MutationObserver(() => {
    if (idleTimer != null) {
      clearTimeout(idleTimer);
    }
    idleTimer = setTimeout(() => {
      tryFill();
    }, 50);
  });
  // Intentionally omit `class` — SPA class churn storms MutationObserver (BW pattern).
  observer.observe(observeTarget, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "hidden", "disabled", "type", "name", "id", "autocomplete"],
  });

  const stopTimer = setTimeout(() => {
    observer.disconnect();
    if (idleTimer != null) {
      clearTimeout(idleTimer);
    }
  }, timeoutMs);

  return () => {
    observer.disconnect();
    clearTimeout(stopTimer);
    if (idleTimer != null) {
      clearTimeout(idleTimer);
    }
  };
}

function inputFilled(el: HTMLInputElement): boolean {
  return el.value.trim().length > 0;
}

/** True when every visible login field on the page has a non-empty value. */
export function loginFormReadyToSubmit(root: ParentNode): boolean {
  const fields = findLoginFields(root);
  // Multi-step identifier page (username only): never auto-submit — the next
  // step mounts password/OTP on the same origin after the user continues.
  if (fields.password.length === 0 && fields.otp.length === 0) {
    return false;
  }
  const all = [...fields.username, ...fields.password, ...fields.otp];
  if (all.length === 0) {
    return false;
  }
  return all.every(inputFilled);
}

function resolveFormForFields(fields: ReturnType<typeof findLoginFields>): HTMLFormElement | null {
  const sample = fields.password[0] ?? fields.username[0] ?? fields.otp[0] ?? null;
  return sample?.form ?? null;
}

export function findSubmitControl(form: HTMLFormElement): HTMLElement | null {
  const explicit = form.querySelector<HTMLElement>(
    'button[type="submit"], input[type="submit"], button:not([type]), [type="submit"]',
  );
  if (explicit && isVisibleFillableElementLike(explicit)) {
    return explicit;
  }
  const buttons = Array.from(form.querySelectorAll("button")).filter((btn) => {
    if (!(btn instanceof HTMLButtonElement)) {
      return false;
    }
    const type = (btn.type || "submit").toLowerCase();
    return type === "submit" && isVisibleFillableElementLike(btn);
  });
  return buttons[0] ?? null;
}

function isVisibleFillableElementLike(el: HTMLElement): boolean {
  if (el instanceof HTMLButtonElement && el.disabled) {
    return false;
  }
  if (el instanceof HTMLInputElement && el.disabled) {
    return false;
  }
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (style && (style.visibility === "hidden" || style.display === "none")) {
    return false;
  }
  return el.getClientRects().length > 0;
}

/** Submit the nearest login form when all filled fields look ready. */
export function submitLoginFormIfReady(root: ParentNode): boolean {
  const fields = findLoginFields(root);
  if (!loginFormReadyToSubmit(root)) {
    return false;
  }
  const form = resolveFormForFields(fields);
  if (!form) {
    return false;
  }
  const submitControl = findSubmitControl(form);
  if (submitControl) {
    submitControl.click();
    return true;
  }
  if (typeof form.requestSubmit === "function") {
    form.requestSubmit();
    return true;
  }
  form.submit();
  return true;
}

export function fillLoginFormAndMaybeSubmit(
  root: ParentNode,
  payload: { username: string; password: string; totp?: string },
  options?: FillLoginFormOptions,
): { filled: boolean; submitted: boolean } {
  fillLoginForm(root, payload, options);
  const submitted = submitLoginFormIfReady(root);
  return { filled: true, submitted };
}

function autocompleteIncludes(el: HTMLInputElement, token: string): boolean {
  // Use the page's original value when the extension rewrote autocomplete.
  const marker = el.getAttribute("data-okkey-autocomplete");
  const ac = (
    marker !== null ? marker : el.getAttribute("autocomplete") || el.autocomplete || ""
  ).toLowerCase();
  return ac.split(/\s+/).some((part) => {
    const p = part.trim();
    return p === token || p.endsWith(`-${token}`) || p.startsWith(`${token}-`);
  });
}

/**
 * Read username/password currently in the page (for save-password capture).
 * Register: prefers `new-password` over confirm/repeat; username may be email.
 *
 * Light-DOM only by default — submit/click capture must finish before navigation
 * unload drops the pending-save SW message (full shadow walk is too slow on big pages).
 */
export function captureLoginCredentials(
  root: ParentNode,
  options?: FindLoginFieldsOptions,
): { username: string; password: string } | null {
  const fields = findLoginFields(root, { includeOpenShadow: false, ...options });
  const hints = fields.password.map((el) => collectInputHints(el));
  const roles = hints.map((hint, index) =>
    resolvePasswordFieldRole(hint, hints, {
      passwordIndex: index,
      passwordCount: hints.length,
    }),
  );
  const values = fields.password.map((el) => el.value?.trim() ?? "");
  const pick = (role: PasswordFieldRole): string =>
    values.find((value, index) => value && roles[index] === role) ?? "";
  // Change-password form: the current field is never the password to save, even when
  // the site (or any autocomplete token) labels it `new-password`.
  const isChangeForm =
    hints.length >= 2 &&
    roles.includes("current") &&
    (roles.includes("new") || roles.includes("confirm"));
  let password = pick("new") || pick("confirm");
  if (!password && !isChangeForm) {
    password = values.find((value) => value) ?? "";
  }
  if (!password) {
    return null;
  }
  const username =
    fields.username
      .filter((el) => !isOneTimeCodeUsernameCandidate(el))
      .map((el) => el.value?.trim() ?? "")
      .find((value) => value.length > 0) ?? "";
  return { username, password };
}

const OTP_CONFIRMATION_VALUE = /^\d{6,8}$/;

/** Hint blob plus its tokenized form (`otp_attempt` → `otp attempt`) for keyword tests. */
function hintBlobVariants(hints: AutofillInputHints): string[] {
  const blob = attrBlob(hints);
  return [blob, tokenizeHintText(blob)];
}

/**
 * True when the field is a one-time code / PIN input (2FA, TOTP, SMS, verification code).
 * Backup / recovery code fields are excluded (they never classify as OTP).
 */
export function isOneTimeCodeField(el: HTMLInputElement): boolean {
  const hints = collectInputHints(el);
  if (isBackupOrRecoveryCodeField(hints)) {
    return false;
  }
  if (autocompleteIncludes(el, "one-time-code")) {
    return true;
  }
  if (classifyLoginInput(hints) === "otp") {
    return true;
  }
  return hintBlobVariants(hints).some((blob) => OTP_HINT.test(blob));
}

/**
 * A field that must never supply the username of a save/update offer: an OTP-like field,
 * or a 6-8 digit confirmation code coming from a field with weak code / PIN / token hints.
 */
function isOneTimeCodeUsernameCandidate(el: HTMLInputElement): boolean {
  if (isOneTimeCodeField(el)) {
    return true;
  }
  const value = el.value?.trim() ?? "";
  if (!OTP_CONFIRMATION_VALUE.test(value)) {
    return false;
  }
  const blob = attrBlob(collectInputHints(el));
  return OTP_WEAK_TOKEN.test(tokenizeHintText(blob)) && !NON_OTP_CODE_HINT.test(blob);
}

/** URL path of a 2FA management page (`/-/profile/two_factor_auth`, `/settings/2fa`, `/mfa`, `/totp`). */
export function isTwoFactorManagementUrl(url: string): boolean {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    /* treat the input as a bare path */
  }
  return /two[-_]?factor|(?<![a-z0-9])(?:2fa|mfa|totp)(?![a-z0-9])/i.test(path);
}

function rootPageUrl(root: ParentNode): string {
  // Duck-typed: in unit tests the jsdom realm differs from the global Document.
  const node = root as Node;
  const doc = node.nodeType === 9 ? (root as Document) : (node.ownerDocument ?? null);
  try {
    return doc?.defaultView?.location?.href ?? "";
  } catch {
    return "";
  }
}

/**
 * True for a 2FA setup / confirmation / disable form: a current-password field with no
 * new-password field and no real identifier, where the form carries an OTP / PIN field
 * or the page is a 2FA management page. Such a form must never produce a save offer.
 */
export function isTwoFactorManagementForm(root: ParentNode, pageUrl?: string): boolean {
  const fields = findLoginFields(root, { includeOpenShadow: false });
  if (fields.password.length === 0) {
    return false;
  }
  const hints = fields.password.map((el) => collectInputHints(el));
  const hasNewPassword = fields.password.some((el, index) => {
    if (autocompleteIncludes(el, "new-password")) {
      return true;
    }
    const role = resolvePasswordFieldRole(hints[index]!, hints, {
      passwordIndex: index,
      passwordCount: fields.password.length,
    });
    return role === "new" || role === "confirm";
  });
  if (hasNewPassword) {
    return false;
  }
  // A real identifier means a sign-in form (possibly with an inline OTP step).
  if (fields.username.some((el) => !isOneTimeCodeUsernameCandidate(el))) {
    return false;
  }
  if (isTwoFactorManagementUrl(pageUrl ?? rootPageUrl(root))) {
    return true;
  }
  const inputs = Array.from(root.querySelectorAll("input")).filter(
    (el): el is HTMLInputElement => el instanceof HTMLInputElement,
  );
  return (
    fields.otp.length > 0 ||
    fields.username.length > 0 ||
    inputs.some((el) => el.type.toLowerCase() !== "password" && isOneTimeCodeField(el))
  );
}

/**
 * {@link captureLoginCredentials} for save/update offers: returns null for 2FA
 * management forms. `fallbackRoot` (usually the document) is tried when `root`
 * yields nothing and is not itself a 2FA management form.
 */
export function captureLoginCredentialsForOffer(
  root: ParentNode,
  options?: { pageUrl?: string; fallbackRoot?: ParentNode | null },
): { username: string; password: string } | null {
  const pageUrl = options?.pageUrl;
  if (isTwoFactorManagementForm(root, pageUrl)) {
    return null;
  }
  const raw = captureLoginCredentials(root);
  if (raw) {
    return raw;
  }
  const fallback = options?.fallbackRoot;
  if (!fallback || isTwoFactorManagementForm(fallback, pageUrl)) {
    return null;
  }
  return captureLoginCredentials(fallback);
}

/**
 * Capture-phase snapshot for one container (form, dialog or document): credentials plus
 * the form type resolved while the container is still laid out, so a save offer survives
 * the container being removed from the DOM right after the click.
 */
export function captureCredentialsForScope(
  scope: ParentNode,
  options?: { urlPath?: string },
): { username: string; password: string; formType: AutofillFormType } | null {
  const raw = captureLoginCredentials(scope);
  if (!raw) {
    return null;
  }
  let formType: AutofillFormType = "unknown";
  try {
    const doc = (scope as Node).nodeType === 9 ? (scope as Document) : (scope as Node).ownerDocument;
    if (doc) {
      formType = detectFormTypeForRoot(scope, doc, {
        urlPath: options?.urlPath,
        formEl: scope instanceof Element ? scope : null,
      });
    }
  } catch {
    /* keep unknown */
  }
  return { ...raw, formType };
}

/**
 * {@link captureCredentialsForScope} for save/update offers: keeps the click-time form type
 * and never returns credentials for 2FA management forms.
 */
export function captureCredentialsForScopeOffer(
  root: ParentNode,
  options?: { urlPath?: string; fallbackRoot?: ParentNode | null },
): { username: string; password: string; formType: AutofillFormType } | null {
  if (isTwoFactorManagementForm(root)) {
    return null;
  }
  const raw = captureCredentialsForScope(root, options);
  if (raw) {
    return raw;
  }
  const fallback = options?.fallbackRoot;
  if (!fallback || isTwoFactorManagementForm(fallback)) {
    return null;
  }
  return captureCredentialsForScope(fallback, options);
}

/**
 * Login typed on a username-only step (no password value on the page yet).
 * Returns null when a password is present or no login value was typed.
 */
export function captureUsernameOnlyStep(
  root: ParentNode,
  options?: FindLoginFieldsOptions,
): string | null {
  const fields = findLoginFields(root, { includeOpenShadow: false, ...options });
  if (fields.password.some((el) => (el.value?.trim() ?? "").length > 0)) {
    return null;
  }
  const username =
    fields.username
      .filter((el) => !isOneTimeCodeUsernameCandidate(el))
      .map((el) => el.value?.trim() ?? "")
      .find((value) => value.length > 0) ?? "";
  return username || null;
}
