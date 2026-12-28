import {
  classifyAutofillInput,
  collectInputHints,
  isDeniedAutofillField,
  queryAutofillInputs,
  tokenizeHintText,
  type AutofillFieldKind,
  type AutofillInputHints,
} from "./autofillFieldClassify.ts";
import {
  ACCOUNT_CREATION_PASSWORD_HINT,
  CHANGE_PASSWORD_TEXT,
  CONFIRM_PASSWORD_HINT,
  CONFIRM_PASSWORD_ROLE_HINT,
  CURRENT_PASSWORD_ROLE_HINT,
  EMAIL_OTP_URL,
  NEW_PASSWORD_ROLE_HINT,
  REGISTER_HEADING,
  SIGN_IN_HEADING,
  TWO_FACTOR_TEXT,
} from "./autofillDictionaries.ts";
import {
  isElementVisiblyFillable,
  isFieldInActiveLayout,
  isStyleVisible,
  resolveLogicalAutofillInputs,
} from "./autofillDomLayers.ts";

/**
 * High-level page/form intent for autofill suggestions & generators.
 * `search` → skip autofill; `login` → only login items; `register` → personal_data + generators.
 */
export type AutofillFormType =
  | "login"
  | "register"
  | "checkout"
  | "identity"
  | "search"
  | "unknown";

export type AutofillFormSignals = {
  fieldKinds: AutofillFieldKind[];
  passwordFields: AutofillInputHints[];
  /** True when ≥2 password fields or one looks like confirm/repeat. */
  hasConfirmPassword: boolean;
  hasNewPasswordAc: boolean;
  hasCurrentPasswordAc: boolean;
  formTextBlob: string;
  urlPath: string;
  /** Visible headings of the active form (subset of {@link formTextBlob}). */
  headingText?: string;
  /** Labels of the active submit controls (subset of {@link formTextBlob}). */
  submitText?: string;
  /**
   * Labels of `type="button"` controls of a form that also has a real submit control
   * (view toggles such as «Регистрация» / «Sign up»). Weighed below submit / heading text.
   */
  secondaryText?: string;
  /** Resolved role per entry of {@link passwordFields}; derived when absent. */
  passwordRoles?: (PasswordFieldRole | null)[];
};

/**
 * Unicode-aware edges — JS `\b` is ASCII-only, so RU «Вход»/«Войти» never matched.
 * Lookbehind/ahead treat letters (any script), digits, and `_` as word chars.
 */
const REGISTER_TEXT =
  /(?<![\p{L}\p{N}_])(?:sign[-_\s]?up|register|registration|create[-_\s]?account|join[-_\s]?now|get[-_\s]?started|регистрац\p{L}*|зарегистрир\p{L}*|создать\s*аккаунт|создай(?:те)?\s*аккаунт|завести\s*аккаунт|registrier\p{L}*|konto\s+erstellen|konto\s+anlegen)(?![\p{L}\p{N}_])/iu;

const LOGIN_TEXT =
  /(?<![\p{L}\p{N}_])(?:sign[-_\s]?in|log[-_\s]?in|log[-_\s]?on|auth(?:enticate)?|войти|вход(?:[аеу]|ите)?|авторизац\p{L}*|anmelden|anmeldung|einloggen)(?![\p{L}\p{N}_])/iu;

/** “Back to Login” / “Go to login” on a register form must not count as a login signal. */
const BACK_TO_LOGIN_TEXT =
  /(?<![\p{L}\p{N}_])(?:(?:back|go|goto|return)\s+to\s+log[-_\s]?in|назад\s+(?:ко?\s+)?входу|к\s+входу)(?![\p{L}\p{N}_])/giu;

/** Strong login cue even when password uses autocomplete=new-password (Shopify, etc.). */
const FORGOT_PASSWORD_TEXT =
  /(?<![\p{L}\p{N}_])(?:forgot(?:\s+\w+){0,3}\s+password|password\s+reset|забыл[аи]?\s+парол\p{L}*|восстанов(?:ить|ление)\s+парол\p{L}*|passwort\s+vergessen)(?![\p{L}\p{N}_])/iu;

function textSuggestsLogin(text: string): boolean {
  const cleaned = text.replace(BACK_TO_LOGIN_TEXT, " ");
  return LOGIN_TEXT.test(cleaned) || FORGOT_PASSWORD_TEXT.test(cleaned);
}

const CHECKOUT_TEXT =
  /\b(checkout|payment|billing|pay\b|корзин|оплат|платеж|checkout)\b/i;

const IDENTITY_TEXT =
  /\b(profile|account[-_\s]?settings|personal[-_\s]?info|edit[-_\s]?profile|профиль|личные\s*данные|настройки\s*аккаунт)\b/i;

const SEARCH_TEXT = /\b(search|поиск|найти|filter|фильтр)\b/i;

const OTP_STEP_TEXT =
  /one[-_\s]?time|email[-_]?otp|(?:^|\/)otp(?:\/|$|\?)|\b2fa\b|\bmfa\b|passcode/i;

const CONTINUE_TEXT = /(?<![\p{L}\p{N}_])(?:continue|next|далее|продолжить|weiter)(?![\p{L}\p{N}_])/iu;

const LOGIN_URL =
  /(?:^|[/_.-])(?:log[-_]?in|sign[-_]?in|log[-_]?on|auth|authenticate|session|sso|anmelden)(?:$|[/_.?#-])/i;

const REGISTER_URL =
  /(?:^|[/_.-])(?:register|registration|sign[-_]?up|join|create[-_]?account|enroll|registrierung)(?:$|[/_.?#-])/i;

const CHANGE_PASSWORD_URL =
  /(?:change|update|edit)[-_]?password|password[-_/](?:change|edit|update)|(?:^|\/)(?:passwords?|security)(?:\/|$)/i;

const TWO_FACTOR_URL = /two[-_]?factor|(?:^|\/)(?:2fa|mfa|tfa|totp|otp)(?:[/_-]|$|\?)/i;

const CONFIRM_PASSWORD = CONFIRM_PASSWORD_HINT;

/** Account-creation keywords on field / siblings. */
const ACCOUNT_CREATION_PASSWORD = ACCOUNT_CREATION_PASSWORD_HINT;

const CC_KINDS = new Set<AutofillFieldKind>([
  "cc-number",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
  "cc-csc",
  "cc-name",
]);
const IDENTITY_KINDS = new Set<AutofillFieldKind>([
  "given-name",
  "family-name",
  "additional-name",
  "name",
  "tel",
  "bday",
  "sex",
  "organization",
  "organization-title",
  "address",
  "street-address",
  "address-house",
  "address-apartment",
  "address-level1",
  "address-level2",
  "postal-code",
  "country",
]);

function acToken(ac: string, token: string): boolean {
  return ac.split(/\s+/).some((part) => {
    const p = part.toLowerCase();
    return p === token || p.endsWith(`-${token}`) || p.startsWith(`${token}-`);
  });
}

function hintBlob(hints: AutofillInputHints): string {
  return [
    hints.name,
    hints.id,
    hints.autocomplete,
    hints.placeholder,
    hints.ariaLabel,
    hints.labelText,
    hints.attributeText,
  ]
    .filter(Boolean)
    .join(" ");
}

function isPasswordLikeHints(hints: AutofillInputHints): boolean {
  return (hints.type || "").toLowerCase() === "password";
}

/** Password role after field kind is password: current / new / confirm. */
export type PasswordFieldRole = "current" | "new" | "confirm";

/** Accumulated evidence per password role (see {@link PASSWORD_ROLE_WEIGHTS}). */
export type PasswordRoleScores = Record<PasswordFieldRole, number>;

/**
 * Weights for password-role evidence. Text cues from labels outweigh a single
 * contradictory `autocomplete`, so `autocomplete="new-password"` on a field labelled
 * "Current password" still resolves to current.
 */
export const PASSWORD_ROLE_WEIGHTS = {
  autocompleteCurrent: 5,
  autocompleteMistake: 4,
  autocompleteNew: 4,
  autocompleteNewAsConfirm: 2,
  labelAria: 6,
  attributes: 4,
  position: 3,
  siblingRole: 2,
  heading: 2,
  defaultCurrent: 1,
} as const;

/** Minimum intrinsic score for a sibling to count as an explicit role holder. */
const EXPLICIT_ROLE_SCORE = 4;

const ROLE_TIE_ORDER: readonly PasswordFieldRole[] = ["current", "new", "confirm"];

/** True when autocomplete is the non-spec site mistake `password` (→ current). */
function hasPasswordAutocompleteMistake(ac: string): boolean {
  return ac.split(/\s+/).some((part) => part === "password");
}

/** Role named by free text; current beats confirm beats new within one source. */
function textPasswordRoleCue(text: string): PasswordFieldRole | null {
  if (!text.trim()) {
    return null;
  }
  const tokens = tokenizeHintText(text);
  if (CURRENT_PASSWORD_ROLE_HINT.test(tokens)) {
    return "current";
  }
  if (CONFIRM_PASSWORD_ROLE_HINT.test(tokens) || CONFIRM_PASSWORD.test(text)) {
    return "confirm";
  }
  if (NEW_PASSWORD_ROLE_HINT.test(tokens) || ACCOUNT_CREATION_PASSWORD.test(tokens)) {
    return "new";
  }
  return null;
}

function emptyRoleScores(): PasswordRoleScores {
  return { current: 0, new: 0, confirm: 0 };
}

/** Evidence carried by the field itself (autocomplete, label/aria, name/id/attributes). */
function intrinsicPasswordRoleScores(hints: AutofillInputHints): PasswordRoleScores {
  const w = PASSWORD_ROLE_WEIGHTS;
  const scores = emptyRoleScores();
  const ac = (hints.autocomplete ?? "").toLowerCase();
  if (acToken(ac, "current-password")) {
    scores.current += w.autocompleteCurrent;
  } else if (hasPasswordAutocompleteMistake(ac)) {
    scores.current += w.autocompleteMistake;
  }
  if (acToken(ac, "new-password")) {
    scores.new += w.autocompleteNew;
    scores.confirm += w.autocompleteNewAsConfirm;
  }
  const labelCue = textPasswordRoleCue([hints.labelText, hints.ariaLabel].filter(Boolean).join(" "));
  if (labelCue) {
    scores[labelCue] += w.labelAria;
  }
  const attrCue = textPasswordRoleCue(
    [hints.name, hints.id, hints.placeholder, hints.attributeText].filter(Boolean).join(" "),
  );
  if (attrCue) {
    scores[attrCue] += w.attributes;
  }
  return scores;
}

/** True when the field itself names the current password, or is a lone re-auth "confirm". */
function isExplicitCurrentPassword(hints: AutofillInputHints | undefined): boolean {
  if (!hints) {
    return false;
  }
  const role = explicitRole(intrinsicPasswordRoleScores(hints));
  return role === "current" || role === "confirm";
}

function topRole(scores: PasswordRoleScores): PasswordFieldRole {
  let best: PasswordFieldRole = ROLE_TIE_ORDER[0];
  for (const role of ROLE_TIE_ORDER) {
    if (scores[role] > scores[best]) {
      best = role;
    }
  }
  return best;
}

function explicitRole(scores: PasswordRoleScores): PasswordFieldRole | null {
  const role = topRole(scores);
  return scores[role] >= EXPLICIT_ROLE_SCORE ? role : null;
}

/** Structural equality — callers often pass re-collected hint objects for the same field. */
function sameHints(a: AutofillInputHints, b: AutofillInputHints): boolean {
  return (
    a === b ||
    ((a.type ?? "") === (b.type ?? "") &&
      (a.name ?? "") === (b.name ?? "") &&
      (a.id ?? "") === (b.id ?? "") &&
      (a.autocomplete ?? "") === (b.autocomplete ?? "") &&
      (a.placeholder ?? "") === (b.placeholder ?? "") &&
      (a.labelText ?? "") === (b.labelText ?? "") &&
      (a.ariaLabel ?? "") === (b.ariaLabel ?? "") &&
      (a.attributeText ?? "") === (b.attributeText ?? ""))
  );
}

function isPasswordKindHints(hints: AutofillInputHints): boolean {
  return isPasswordLikeHints(hints) && classifyAutofillInput(hints) === "password";
}

/**
 * Score current / new / confirm for a password field against its visible siblings.
 * Evidence: autocomplete, label/aria, name/id/attributes, position among visible
 * passwords, explicit roles of siblings, and the form heading. Returns null for
 * non-password fields.
 */
export function scorePasswordFieldRole(
  hints: AutofillInputHints,
  siblings: readonly AutofillInputHints[] = [],
  options?: { formHeading?: string; passwordIndex?: number; passwordCount?: number },
): PasswordRoleScores | null {
  if (!isPasswordKindHints(hints)) {
    return null;
  }
  const w = PASSWORD_ROLE_WEIGHTS;
  const scores = intrinsicPasswordRoleScores(hints);
  const own = explicitRole(scores);

  const passwords = siblings.filter((sib) => isPasswordLikeHints(sib));
  let selfAt = passwords.indexOf(hints);
  if (selfAt < 0) {
    selfAt = passwords.findIndex((sib) => sameHints(sib, hints));
  }
  const others = passwords.filter((_, i) => i !== selfAt);
  const index = options?.passwordIndex ?? (selfAt >= 0 ? selfAt : undefined);
  const count =
    options?.passwordCount ?? (selfAt >= 0 ? passwords.length : others.length + 1);

  if (typeof index === "number" && index >= 0 && index < count) {
    if (count >= 3) {
      const role: PasswordFieldRole =
        index === 0 ? "current" : index === count - 1 ? "confirm" : "new";
      scores[role] += w.position;
    } else if (count === 2) {
      scores[index === 0 ? "new" : "confirm"] += 2;
    }
  }

  const selfOrder = selfAt >= 0 ? selfAt : (index ?? passwords.length);
  const otherRoles = passwords
    .map((sib, i) => ({ sib, i }))
    .filter(({ i }) => i !== selfAt)
    .map(({ sib, i }) => ({
      role: explicitRole(intrinsicPasswordRoleScores(sib)),
      before: i < selfOrder,
    }));
  if (otherRoles.some((o) => o.role === "current") && own !== "current") {
    scores.new += w.siblingRole;
  }
  if (otherRoles.some((o) => o.role === "confirm") && own !== "confirm") {
    scores.new += w.siblingRole;
  }
  if (otherRoles.some((o) => o.role === "new" && o.before) && own !== "new") {
    scores.confirm += w.siblingRole;
  }

  const heading = options?.formHeading ?? "";
  if (count >= 2 && heading && REGISTER_HEADING.test(heading)) {
    scores[index === 0 ? "new" : "confirm"] += w.heading;
  } else if (count >= 2 && heading && SIGN_IN_HEADING.test(heading) && index === 0) {
    scores.current += w.heading;
  }

  // A lone password asking to "confirm" is a re-authentication prompt, not a confirm copy.
  // Transfer the confirm evidence so it always outweighs the label/attribute cue itself.
  if (passwords.length > 0 && others.length === 0 && count <= 1 && own === "confirm") {
    scores.current += scores.confirm;
  }

  scores.current += w.defaultCurrent;
  return scores;
}

/** Resolve password role: current / new / confirm (highest {@link scorePasswordFieldRole}). */
export function resolvePasswordFieldRole(
  hints: AutofillInputHints,
  siblings: readonly AutofillInputHints[] = [],
  options?: { formHeading?: string; passwordIndex?: number; passwordCount?: number },
): PasswordFieldRole | null {
  const scores = scorePasswordFieldRole(hints, siblings, options);
  return scores ? topRole(scores) : null;
}

/**
 * Password field for account creation / change: resolved role is new or confirm.
 */
export function isNewPasswordField(
  hints: AutofillInputHints,
  siblings: readonly AutofillInputHints[] = [],
): boolean {
  const role = resolvePasswordFieldRole(hints, siblings);
  return role === "new" || role === "confirm";
}

/** Login / current password: resolved role is current. */
export function isCurrentPasswordField(
  hints: AutofillInputHints,
  siblings: readonly AutofillInputHints[] = [],
): boolean {
  return resolvePasswordFieldRole(hints, siblings) === "current";
}

function isConfirmPasswordHints(hints: AutofillInputHints): boolean {
  if (!isPasswordLikeHints(hints)) {
    return CONFIRM_PASSWORD.test(hintBlob(hints));
  }
  return explicitRole(intrinsicPasswordRoleScores(hints)) === "confirm";
}

type ActiveFormText = { blob: string; heading: string; submit: string; secondary: string };

const HEADING_SELECTOR =
  "h1, h2, h3, h4, h5, h6, [role='heading'], legend, .title, .form-title";

const SUBMIT_SELECTOR = "button[type='submit'], button:not([type]), input[type='submit']";

const SECONDARY_BUTTON_SELECTOR = "button[type='button'], input[type='button']";

const TAB_SWITCHER_SELECTOR =
  "[role='tab'], [role='tablist'], [aria-selected='false'], [data-state='inactive']";

const DIALOG_SELECTOR =
  "dialog, [role='dialog'], [role='alertdialog'], [aria-modal='true'], .modal, .modal-dialog";

const MAX_CONTAINER_DEPTH = 6;

/** Class token naming a tab switcher (`tabs`, `nav-tabs`, `auth-tab`) but not a tab panel. */
function isTabSwitcherClass(className: string): boolean {
  return className.split(/\s+/).some((token) => {
    const parts = token.toLowerCase().split(/[-_]+/);
    if (parts.some((p) => p === "pane" || p === "panel" || p === "content" || p === "body")) {
      return false;
    }
    return parts.some((p) => p === "tab" || p === "tabs" || p === "tablist" || p === "tabset");
  });
}

/**
 * Text that belongs to the active form: visible, not a link, not a tab switcher /
 * inactive tab between `el` and `stopAt`.
 */
function isActiveFormText(el: Element, stopAt: Element | null): boolean {
  let cursor: Element | null = el;
  while (cursor && cursor !== stopAt) {
    if (cursor.tagName === "A" || cursor.matches(TAB_SWITCHER_SELECTOR)) {
      return false;
    }
    const className = typeof cursor.className === "string" ? cursor.className : "";
    if (className && isTabSwitcherClass(className)) {
      return false;
    }
    cursor = cursor.parentElement;
  }
  return isStyleVisible(el);
}

function elementLabel(el: Element): string {
  const raw = el instanceof HTMLInputElement ? el.value : el.textContent;
  return (raw || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
}

function countFieldInputs(root: Element): number {
  return root.querySelectorAll(
    "input:not([type='hidden']):not([type='submit']):not([type='button']), select, textarea",
  ).length;
}

/** Heading just above the active form (`<h1>` sibling, card header) when the wrapper owns only this form. */
function outerHeadingText(root: Element): string {
  const body = root.ownerDocument.body;
  const ownInputs = countFieldInputs(root);
  let anchor: Element | null = root;
  for (let level = 0; level < 3 && anchor && anchor !== body; level++) {
    const parent: Element | null = anchor.parentElement;
    let sib = anchor.previousElementSibling;
    for (let i = 0; i < 3 && sib; i++, sib = sib.previousElementSibling) {
      if (countFieldInputs(sib) > 0) {
        break;
      }
      const heading = sib.matches(HEADING_SELECTOR) ? sib : sib.querySelector(HEADING_SELECTOR);
      if (heading && isActiveFormText(heading, parent)) {
        const text = elementLabel(heading);
        if (text) {
          return text;
        }
      }
    }
    if (!parent || parent === body || countFieldInputs(parent) > ownInputs) {
      break;
    }
    anchor = parent;
  }
  return "";
}

/**
 * Text of the active form / container only: form attributes, visible headings,
 * submit and secondary button labels, forgot-password links. Links, tab switchers and
 * hidden panels are excluded so a "Sign up" tab cannot turn a login form into register.
 */
function collectActiveFormText(root: Element | null, doc: Document): ActiveFormText {
  const parts: string[] = [];
  const headings: string[] = [];
  const submits: string[] = [];
  let secondary = "";
  if (root instanceof HTMLFormElement) {
    parts.push(root.id, root.name, root.action, root.className, root.getAttribute("aria-label") ?? "");
  }
  try {
    const scope = root ?? doc.body;
    if (!scope) {
      return { blob: "", heading: "", submit: "", secondary: "" };
    }
    if (root && root !== doc.body) {
      const outer = outerHeadingText(root);
      if (outer) {
        headings.push(outer);
      }
    }
    for (const heading of Array.from(scope.querySelectorAll(HEADING_SELECTOR))) {
      if (headings.length >= 6) {
        break;
      }
      const text = elementLabel(heading);
      if (text && isActiveFormText(heading, scope)) {
        headings.push(text);
      }
    }
    for (const btn of Array.from(scope.querySelectorAll(SUBMIT_SELECTOR))) {
      if (submits.length >= 4) {
        break;
      }
      const label = elementLabel(btn);
      if (label && isActiveFormText(btn, scope)) {
        submits.push(label);
      }
    }
    const secondaryLabels: string[] = [];
    for (const btn of Array.from(scope.querySelectorAll(SECONDARY_BUTTON_SELECTOR))) {
      if (secondaryLabels.length >= 4) {
        break;
      }
      const label = elementLabel(btn);
      if (label && isActiveFormText(btn, scope)) {
        secondaryLabels.push(label);
      }
    }
    // Without a real submit control (SPA) the button CTAs are the submit; otherwise they are
    // toggles / navigation («Регистрация», «Sign up») and must not outweigh the submit label.
    if (submits.length === 0) {
      parts.push(...secondaryLabels);
    } else {
      secondary = secondaryLabels.join(" ");
    }
    // “Forgot password?” is a strong login cue (plain <a>, not a submit button).
    for (const link of Array.from(scope.querySelectorAll("a[href]")).slice(0, 12)) {
      const label = link.textContent?.trim() ?? "";
      if (label && FORGOT_PASSWORD_TEXT.test(label) && isStyleVisible(link)) {
        parts.push(label);
      }
    }
  } catch {
    /* ignore */
  }
  const heading = headings.join(" ");
  const submit = submits.join(" ");
  return {
    blob: [...parts, heading, submit].filter(Boolean).join(" "),
    heading,
    submit,
    secondary,
  };
}

/**
 * Active container for a field outside any `<form>`: the enclosing dialog, else the
 * nearest ancestor (≤ {@link MAX_CONTAINER_DEPTH} levels) that owns a button.
 */
function resolveActiveFormRoot(input: HTMLInputElement): Element | null {
  const form = input.form ?? input.closest("form");
  if (form) {
    return form;
  }
  const dialog = input.closest(DIALOG_SELECTOR);
  if (dialog) {
    return dialog;
  }
  const body = input.ownerDocument.body;
  let cursor = input.parentElement;
  for (let depth = 0; cursor && cursor !== body && depth < MAX_CONTAINER_DEPTH; depth++) {
    if (cursor.querySelector("button, input[type='submit'], [role='button']")) {
      return cursor;
    }
    cursor = cursor.parentElement;
  }
  return body;
}

/** Visible password inputs of the field's active form / container, in DOM order. */
function activePasswordInputs(input: HTMLInputElement): HTMLInputElement[] {
  const root = resolveActiveFormRoot(input);
  if (!root) {
    return [input];
  }
  const passwords = queryAutofillInputs(root).filter(
    (el) => (el.type || "").toLowerCase() === "password" && (el === input || isFieldInActiveLayout(el)),
  );
  return passwords.includes(input) ? passwords : [...passwords, input];
}

/** Password role of a live input among the visible passwords of its active form. */
function resolvePasswordRoleForInput(input: HTMLInputElement): PasswordFieldRole | null {
  const passwords = activePasswordInputs(input);
  const hints = passwords.map((el) => collectInputHints(el));
  const index = passwords.indexOf(input);
  const root = resolveActiveFormRoot(input);
  const heading = root ? collectActiveFormText(root, input.ownerDocument).heading : "";
  return resolvePasswordFieldRole(hints[index], hints, {
    formHeading: heading,
    passwordIndex: index,
    passwordCount: passwords.length,
  });
}

/**
 * Hidden username/email (e.g. Shopify `#account_email`) still identify login forms
 * even when the visible identifier is plain text / readonly chrome.
 */
function hiddenCredentialKind(hints: AutofillInputHints): AutofillFieldKind | null {
  if ((hints.type || "").toLowerCase() !== "hidden") {
    return null;
  }
  const ac = (hints.autocomplete ?? "").toLowerCase().trim();
  if (acToken(ac, "email") || ac.includes("email")) {
    return "email";
  }
  if (acToken(ac, "username") || ac.includes("username")) {
    return "username";
  }
  return null;
}

/**
 * Collect classified fields inside a form (or document fallback) for form-type heuristics.
 * Uses the same visibility gate as fill ({@link isElementVisiblyFillable}) so off-screen
 * honeypot passwords cannot inflate confirm-password / register detection.
 */
export function collectAutofillFormSignals(
  root: ParentNode,
  options?: {
    urlPath?: string;
    formTextBlob?: string;
    inputs?: HTMLInputElement[];
    headingText?: string;
    submitText?: string;
    secondaryText?: string;
  },
): AutofillFormSignals {
  const fieldKinds: AutofillFieldKind[] = [];
  const passwordFields: AutofillInputHints[] = [];
  const nodes = options?.inputs ?? queryAutofillInputs(root);

  for (const node of nodes) {
    const hints = collectInputHints(node);
    const hiddenKind = hiddenCredentialKind(hints);
    if (hiddenKind) {
      fieldKinds.push(hiddenKind);
      continue;
    }
    if (!isElementVisiblyFillable(node)) {
      continue;
    }
    if (isDeniedAutofillField(hints) && node.type.toLowerCase() !== "password") {
      continue;
    }
    const kind = classifyAutofillInput(hints);
    if (!kind) {
      continue;
    }
    fieldKinds.push(kind);
    if (kind === "password") {
      passwordFields.push(hints);
    }
  }

  const passwordRoles = passwordFields.map((hints, index) =>
    resolvePasswordFieldRole(hints, passwordFields, {
      formHeading: options?.headingText,
      passwordIndex: index,
      passwordCount: passwordFields.length,
    }),
  );
  // A lone "confirm" password is a re-authentication prompt (role resolves to current).
  const hasConfirmPassword =
    passwordFields.length >= 2 ||
    (passwordFields.length === 1
      ? passwordRoles[0] === "confirm"
      : passwordFields.some((hints) => isConfirmPasswordHints(hints)));
  const hasNewPasswordAc = passwordRoles.some((role) => role === "new" || role === "confirm");
  const hasCurrentPasswordAc = passwordRoles.some((role) => role === "current");

  return {
    fieldKinds,
    passwordFields,
    hasConfirmPassword,
    hasNewPasswordAc,
    hasCurrentPasswordAc,
    formTextBlob: options?.formTextBlob ?? "",
    urlPath: options?.urlPath ?? "",
    headingText: options?.headingText,
    submitText: options?.submitText,
    secondaryText: options?.secondaryText,
    passwordRoles,
  };
}

/** Candidate intents scored by {@link scoreAutofillFormType}. */
export type AutofillFormIntent =
  | "search"
  | "checkout"
  | "otp"
  | "change-password"
  | "register"
  | "login"
  | "identity";

/** Tie-break order (most specific first). */
const FORM_INTENT_ORDER: readonly AutofillFormIntent[] = [
  "search",
  "checkout",
  "otp",
  "change-password",
  "register",
  "login",
  "identity",
];

const FORM_INTENT_TYPE: Record<AutofillFormIntent, AutofillFormType> = {
  search: "search",
  checkout: "checkout",
  otp: "login",
  "change-password": "register",
  register: "register",
  login: "login",
  identity: "identity",
};

/** Weights for form-intent evidence; see {@link scoreAutofillFormType}. */
export const FORM_SIGNAL_WEIGHTS = {
  text: 3,
  headingText: 2,
  submitText: 3,
  /** Toggle / navigation buttons next to a real submit control. */
  secondaryText: 1,
  url: 3,
  loginShape: 4,
  credentialPair: 1,
  currentPassword: 2,
  soleCurrentPassword: 5,
  identifierStep: 3,
  confirmPassword: 5,
  newPassword: 4,
  identityWithPassword: 4,
  phoneWithPassword: 1,
  changePasswordRoles: 7,
  otpField: 5,
  card: 10,
  checkoutText: 4,
  identityFields: 5,
  phoneOnly: 3,
  identityText: 2,
  search: 4,
} as const;

/** Below this score the form stays `unknown`. */
export const MIN_FORM_TYPE_SCORE = 3;

export type AutofillFormTypeScore = {
  formType: AutofillFormType;
  intent: AutofillFormIntent | null;
  scores: Record<AutofillFormIntent, number>;
};

/**
 * Weighted form-type scoring from the active form only: field kinds, visible password
 * roles, headings, submit labels, remaining form text and URL path. Every cue adds to an
 * intent; the highest intent wins, so a single «Sign up» link or `new-password` hint cannot
 * override a login-shaped form with login wording.
 */
export function scoreAutofillFormType(signals: AutofillFormSignals): AutofillFormTypeScore {
  const w = FORM_SIGNAL_WEIGHTS;
  const scores: Record<AutofillFormIntent, number> = {
    search: 0,
    checkout: 0,
    otp: 0,
    "change-password": 0,
    register: 0,
    login: 0,
    identity: 0,
  };
  const blob = signals.formTextBlob;
  const heading = signals.headingText ?? "";
  const submit = signals.submitText ?? "";
  const secondary = signals.secondaryText ?? "";
  const url = signals.urlPath;
  const text = `${blob} ${url}`;

  const kinds = new Set(signals.fieldKinds);
  const hasPassword = kinds.has("password");
  const hasOtp = kinds.has("otp");
  const hasUser = kinds.has("username") || kinds.has("email");
  const hasCard = [...kinds].some((k) => CC_KINDS.has(k));
  const hasStrongIdentity = [...kinds].some((k) => k !== "tel" && IDENTITY_KINDS.has(k));
  const hasPhone = kinds.has("tel");
  const hasSpecialty = [...kinds].some(
    (k) =>
      LOYALTY_FORM_FIELD_KINDS.has(k) ||
      VEHICLE_FORM_FIELD_KINDS.has(k) ||
      TRAVEL_FORM_FIELD_KINDS.has(k),
  );
  const passwordCount = signals.passwordFields.length;
  const roles =
    signals.passwordRoles ??
    signals.passwordFields.map((hints, index) =>
      resolvePasswordFieldRole(hints, signals.passwordFields, {
        formHeading: heading,
        passwordIndex: index,
        passwordCount,
      }),
    );
  const hasCurrentRole = roles.includes("current");
  const hasNewRole = roles.includes("new") || roles.includes("confirm");

  const addText = (intent: AutofillFormIntent, test: (value: string) => boolean): void => {
    if (blob && test(blob)) {
      scores[intent] += w.text;
    }
    if (heading && test(heading)) {
      scores[intent] += w.headingText;
    }
    if (submit && test(submit)) {
      scores[intent] += w.submitText;
    }
    if (secondary && test(secondary)) {
      scores[intent] += w.secondaryText;
    }
  };
  const addUrl = (intent: AutofillFormIntent, pattern: RegExp): void => {
    if (url && pattern.test(url)) {
      scores[intent] += w.url;
    }
  };

  // Login
  const loginCue = textSuggestsLogin(blob);
  addText("login", textSuggestsLogin);
  addUrl("login", LOGIN_URL);
  const classicLoginShape =
    hasPassword && hasUser && passwordCount === 1 && !signals.hasConfirmPassword;
  if (classicLoginShape) {
    scores.login += w.loginShape;
    if (
      signals.passwordFields.some(
        (hints) => explicitRole(intrinsicPasswordRoleScores(hints)) === "current",
      )
    ) {
      scores.login += w.currentPassword;
    }
  }
  if (hasPassword && hasUser) {
    scores.login += w.credentialPair;
  }
  // Re-authentication / sudo prompt: one password field that is explicitly the current
  // password (autocomplete, label or attributes) and no identifier. A lone new-password
  // or an ambiguous bare password does not qualify.
  if (
    hasPassword &&
    !hasUser &&
    !hasOtp &&
    passwordCount === 1 &&
    !signals.hasConfirmPassword &&
    !hasNewRole &&
    roles[0] === "current" &&
    isExplicitCurrentPassword(signals.passwordFields[0])
  ) {
    scores.login += w.soleCurrentPassword;
  }
  if (
    !hasPassword &&
    hasUser &&
    !hasCard &&
    !hasStrongIdentity &&
    (loginCue || SIGN_IN_HEADING.test(blob) || CONTINUE_TEXT.test(blob))
  ) {
    scores.login += w.identifierStep;
  }

  // Register
  addText("register", (value) => REGISTER_TEXT.test(value));
  addUrl("register", REGISTER_URL);
  if (signals.hasConfirmPassword) {
    scores.register += w.confirmPassword;
  }
  if (hasNewRole && !hasCurrentRole) {
    scores.register += w.newPassword;
  }
  if (hasPassword && hasStrongIdentity) {
    scores.register += w.identityWithPassword;
  } else if (hasPassword && hasPhone) {
    scores.register += w.phoneWithPassword;
  }

  // Change password (current + new / confirm)
  addText("change-password", (value) => CHANGE_PASSWORD_TEXT.test(value));
  addUrl("change-password", CHANGE_PASSWORD_URL);
  if (hasCurrentRole && hasNewRole) {
    scores["change-password"] += w.changePasswordRoles;
  }

  // OTP / 2FA step: code field, no new password; a current password may accompany it.
  if (hasOtp && !hasNewRole && (!hasPassword || !hasUser)) {
    scores.otp += w.otpField;
  }
  addText("otp", (value) => TWO_FACTOR_TEXT.test(value) || OTP_STEP_TEXT.test(value));
  if (url && (TWO_FACTOR_URL.test(url) || EMAIL_OTP_URL.test(url))) {
    scores.otp += w.url;
  }

  // Checkout
  if (hasCard) {
    scores.checkout += w.card;
  }
  if (CHECKOUT_TEXT.test(text)) {
    scores.checkout += w.checkoutText;
  }

  // Identity / profile
  if (!hasPassword && hasStrongIdentity) {
    scores.identity += w.identityFields;
  } else if (!hasPassword && hasPhone && !hasUser) {
    scores.identity += w.phoneOnly;
  }
  if ((hasStrongIdentity || hasPhone) && IDENTITY_TEXT.test(text)) {
    scores.identity += w.identityText;
  }

  // Search
  if (SEARCH_TEXT.test(text) && !hasPassword && !hasCard && !hasSpecialty) {
    scores.search += w.search;
  }

  let intent: AutofillFormIntent | null = null;
  for (const candidate of FORM_INTENT_ORDER) {
    if (scores[candidate] >= MIN_FORM_TYPE_SCORE && (!intent || scores[candidate] > scores[intent])) {
      intent = candidate;
    }
  }
  return { formType: intent ? FORM_INTENT_TYPE[intent] : "unknown", intent, scores };
}

/** Form type with the highest weighted score ({@link scoreAutofillFormType}). */
export function detectAutofillFormType(signals: AutofillFormSignals): AutofillFormType {
  return scoreAutofillFormType(signals).formType;
}

function documentPath(doc: Document): string {
  try {
    return doc.defaultView?.location?.pathname ?? "";
  } catch {
    return "";
  }
}

/**
 * Resolve form type for a focused input: logical field group of its `<form>`
 * (plus nearby orphan login companions), or of the active container (dialog /
 * nearest block with a button) when the field has no form.
 */
export function detectFormTypeForInput(
  input: HTMLInputElement,
  options?: { urlPath?: string },
): AutofillFormType {
  const form = input.form ?? input.closest("form");
  const root = resolveActiveFormRoot(input);
  const logicalInputs = resolveLogicalAutofillInputs(input);
  const inputs =
    form || !root || root === input.ownerDocument.body
      ? logicalInputs
      : logicalInputs.filter((el) => el === input || root.contains(el));
  const text = collectActiveFormText(root, input.ownerDocument);
  const signals = collectAutofillFormSignals(form ?? root ?? input.ownerDocument, {
    urlPath: options?.urlPath ?? documentPath(input.ownerDocument),
    formTextBlob: text.blob,
    headingText: text.heading,
    submitText: text.submit,
    secondaryText: text.secondary,
    inputs,
  });
  return detectAutofillFormType(signals);
}

/**
 * Resolve form type for a `<form>` (or document) — used on submit / register CTA click.
 */
export function detectFormTypeForRoot(
  root: ParentNode,
  doc: Document,
  options?: { urlPath?: string; formEl?: Element | null },
): AutofillFormType {
  const formEl =
    options?.formEl ?? (root instanceof HTMLFormElement ? root : root.querySelector?.("form"));
  const text = collectActiveFormText(formEl instanceof Element ? formEl : null, doc);
  return detectAutofillFormType(
    collectAutofillFormSignals(root, {
      urlPath: options?.urlPath ?? documentPath(doc),
      formTextBlob: text.blob,
      headingText: text.heading,
      submitText: text.submit,
      secondaryText: text.secondary,
    }),
  );
}

/** Login / register CTAs that are often `type="button"` (SPA) instead of submit. */
const AUTH_SUBMIT_TEXT =
  /(?<![\p{L}\p{N}_])(?:sign[-_\s]?up|sign[-_\s]?in|log[-_\s]?in|log[-_\s]?on|register|registration|create[-_\s]?account|create|continue|next|submit|join|войти|вход(?:[аеу]|ите)?|регистрац\p{L}*|зарегистрир\p{L}*|создать(?:\s*аккаунт)?|продолжить|далее|отправить)(?![\p{L}\p{N}_])/iu;

/** id/name heuristics — demoqa `#register`, Shopify login buttons, etc. */
const AUTH_SUBMIT_ID_NAME =
  /^(?:btn[-_]?)?(?:register|registration|signup|sign[-_]?up|signin|sign[-_]?in|login|log[-_]?in|create[-_]?account|submit)$/i;

/** Save / change CTA labels; only trusted next to several password fields (change-password). */
const SAVE_CHANGE_TEXT =
  /(?<![\p{L}\p{N}_])(?:save|update|change|apply|сохранить|обновить|изменить|сменить|применить)(?![\p{L}\p{N}_])/iu;

/**
 * Container whose credentials a click on `control` submits: its `<form>`, else the
 * enclosing dialog, else the nearest ancestor that owns a password field.
 */
export function resolveCredentialCaptureScope(
  control: Element,
  fallbackInput?: HTMLInputElement | null,
): ParentNode {
  const form = control.closest("form");
  if (form) {
    return form;
  }
  if (fallbackInput?.form && fallbackInput.isConnected) {
    return fallbackInput.form;
  }
  const dialog = control.closest(DIALOG_SELECTOR);
  if (dialog) {
    return dialog;
  }
  const body = control.ownerDocument.body;
  let cursor = control.parentElement;
  for (let depth = 0; cursor && cursor !== body && depth < MAX_CONTAINER_DEPTH; depth++) {
    if (cursor.querySelector('input[type="password"]')) {
      return cursor;
    }
    cursor = cursor.parentElement;
  }
  return control.ownerDocument;
}

/**
 * Container of a password field that has no `<form>`: the enclosing dialog, else the
 * nearest ancestor holding at least two password inputs (current + new). Null otherwise.
 */
export function resolveFormlessPasswordScope(input: HTMLInputElement): Element | null {
  if (input.form || input.closest("form")) {
    return null;
  }
  const dialog = input.closest(DIALOG_SELECTOR);
  if (dialog) {
    return dialog;
  }
  const body = input.ownerDocument.body;
  let cursor = input.parentElement;
  for (let depth = 0; cursor && cursor !== body && depth < MAX_CONTAINER_DEPTH; depth++) {
    if (countPasswordInputs(cursor) >= 2) {
      return cursor;
    }
    cursor = cursor.parentElement;
  }
  return null;
}

function countPasswordInputs(scope: ParentNode): number {
  try {
    return scope.querySelectorAll('input[type="password"]').length;
  } catch {
    return 0;
  }
}

/**
 * True for native submit controls, or type=button / role=button with login/register CTA
 * label near a password field (covers SPA register without form.submit).
 */
export function isAuthCredentialSubmitControl(el: Element): boolean {
  if (el.matches('button[type="submit"], input[type="submit"], button:not([type])')) {
    return true;
  }
  if (!el.matches('button[type="button"], input[type="button"], [role="button"]')) {
    return false;
  }
  const label =
    (
      (el instanceof HTMLInputElement ? el.value : el.textContent) ||
      el.getAttribute("aria-label") ||
      ""
    ).trim();
  // “Back to Login” contains “login” but must not trigger a save offer.
  // Reset lastIndex — BACK_TO_LOGIN_TEXT is /g and .test() is sticky.
  if (label) {
    BACK_TO_LOGIN_TEXT.lastIndex = 0;
    if (BACK_TO_LOGIN_TEXT.test(label)) {
      return false;
    }
  }
  const idOrName = el.id || el.getAttribute("name") || "";
  const labelMatch = Boolean(label && AUTH_SUBMIT_TEXT.test(label));
  const idMatch = Boolean(idOrName && AUTH_SUBMIT_ID_NAME.test(idOrName));
  // Formless change-password dialog: "Save" next to a current + new password pair.
  if (
    !labelMatch &&
    !idMatch &&
    label &&
    SAVE_CHANGE_TEXT.test(label) &&
    countPasswordInputs(resolveCredentialCaptureScope(el)) >= 2
  ) {
    return true;
  }
  if (!labelMatch && !idMatch) {
    return false;
  }
  const form = el.closest("form");
  const root: ParentNode = form ?? el.ownerDocument;
  try {
    return Boolean(root.querySelector?.('input[type="password"]'));
  } catch {
    return false;
  }
}

/**
 * "Next" / "Continue" control on a username-only step (no password field yet), e.g. the
 * Google identifier page. Not a save-offer trigger: used only to remember the login.
 */
export function isIdentifierStepNextControl(el: Element): boolean {
  if (
    !el.matches(
      'button, input[type="submit"], input[type="button"], [role="button"]',
    )
  ) {
    return false;
  }
  const label =
    (
      (el instanceof HTMLInputElement ? el.value : el.textContent) ||
      el.getAttribute("aria-label") ||
      ""
    ).trim();
  BACK_TO_LOGIN_TEXT.lastIndex = 0;
  if (label && BACK_TO_LOGIN_TEXT.test(label)) {
    return false;
  }
  const isNativeSubmit = el.matches(
    'button[type="submit"], input[type="submit"], button:not([type])',
  );
  if (!isNativeSubmit && !(label && AUTH_SUBMIT_TEXT.test(label))) {
    return false;
  }
  const root: ParentNode = el.closest("form") ?? el.ownerDocument;
  try {
    return !root.querySelector?.('input[type="password"]');
  } catch {
    return false;
  }
}

/** Forms where we offer the save-login prompt after submit. */
export function isSaveOfferFormType(formType: AutofillFormType): boolean {
  return formType === "login" || formType === "register";
}

/** True when the focused field is a confirm/repeat password on a register form. */
export function isConfirmPasswordField(input: HTMLInputElement): boolean {
  return isConfirmPasswordHints(collectInputHints(input));
}

/**
 * Username (login) field that is NOT an email — for username generator on register.
 */
export function isUsernameGeneratorField(kind: AutofillFieldKind | null): boolean {
  return kind === "username";
}

/**
 * Password field kind that should open the password generator (register / new-password contexts).
 */
export function isPasswordGeneratorField(kind: AutofillFieldKind | null): boolean {
  return kind === "password";
}

/**
 * True when the focused password field should open the generator.
 * `current-password` (and login current role) always offers saved-login fill, never the generator.
 * Generator is for new-password / confirm on register or change-password forms.
 */
export function shouldOpenPasswordGenerator(
  formType: AutofillFormType,
  kind: AutofillFieldKind | null,
  input?: HTMLInputElement | null,
): boolean {
  if (!isPasswordGeneratorField(kind)) {
    return false;
  }
  if (input) {
    const role = resolvePasswordRoleForInput(input);
    if (role === "current") {
      return false;
    }
    if (role === "new" || role === "confirm") {
      return true;
    }
    if (isConfirmPasswordField(input)) {
      return true;
    }
  }
  // Register without a resolvable current/new split → generator (create-account password).
  if (formType === "register") {
    return true;
  }
  return false;
}

/**
 * Focus-driven `showForInput` auto-expands the register password generator only when empty.
 * Non-empty values (typed or after insert) keep the toggle; manual toggle click still opens.
 */
export function shouldAutoExpandRegisterPasswordGenerator(inputValue: string): boolean {
  return inputValue.trim().length === 0;
}

/**
 * Query form type for vault suggestions.
 * Change-password / register forms stay `register` for generators, but the focused
 * `current-password` field must query as `login` so saved logins are offered.
 */
export function resolveAutofillQueryFormType(
  formType: AutofillFormType,
  input?: HTMLInputElement | null,
): AutofillFormType {
  if (!input || (formType !== "register" && formType !== "unknown")) {
    return formType;
  }
  if (!isPasswordLikeInput(input)) {
    return formType;
  }
  if (resolvePasswordRoleForInput(input) === "current") {
    return "login";
  }
  return formType;
}

function isPasswordLikeInput(input: HTMLInputElement): boolean {
  return (input.type || "").toLowerCase() === "password" || classifyAutofillInput(collectInputHints(input)) === "password";
}

/**
 * Vault categories allowed for a form type + focused field kind.
 * Login never surfaces personal_data; register prefers personal_data for identity fields.
 * `current-password` on register/change-password is remapped via {@link resolveAutofillQueryFormType}.
 */

const LOYALTY_FORM_FIELD_KINDS = new Set([
  "loyalty-provider",
  "loyalty-card-number",
  "loyalty-barcode",
  "loyalty-expiry",
]);
const VEHICLE_FORM_FIELD_KINDS = new Set([
  "vehicle-make-model",
  "vehicle-plate",
  "vehicle-vin",
  "vehicle-inspection-due",
  "vehicle-insurance-policy-number",
  "vehicle-insurer",
  "vehicle-insurance-valid-until",
]);
const TRAVEL_FORM_FIELD_KINDS = new Set([
  "travel-transport-type",
  "travel-carrier",
  "travel-trip-number",
  "travel-departure-at",
  "travel-from",
  "travel-to",
  "travel-booking-reference",
  "travel-passengers",
  "travel-seats",
]);

export function categoriesAllowedForFormType(
  formType: AutofillFormType,
  fieldKind: string | null | undefined,
  options?: { passwordRole?: PasswordFieldRole | null },
): readonly string[] | null {
  // Specialty kinds never mix with login / personal_data buckets.
  if (fieldKind && LOYALTY_FORM_FIELD_KINDS.has(fieldKind)) {
    return ["loyalty_card"];
  }
  if (fieldKind && VEHICLE_FORM_FIELD_KINDS.has(fieldKind)) {
    return ["vehicle"];
  }
  if (fieldKind && TRAVEL_FORM_FIELD_KINDS.has(fieldKind)) {
    return ["travel_booking"];
  }
  // null = no restriction beyond categoriesForFieldKinds
  if (formType === "search") {
    return [];
  }
  if (formType === "login") {
    return ["login"];
  }
  if (formType === "register") {
    // Current-password on change-password → saved logins; new/confirm → generator only.
    if (fieldKind === "password") {
      if (options?.passwordRole === "current") {
        return ["login"];
      }
      return [];
    }
    return ["personal_data"];
  }
  if (formType === "checkout") {
    if (
      fieldKind === "cc-number" ||
      fieldKind === "cc-exp" ||
      fieldKind === "cc-exp-month" ||
      fieldKind === "cc-exp-year" ||
      fieldKind === "cc-csc" ||
      fieldKind === "cc-name"
    ) {
      return ["credit_card"];
    }
    if (
      fieldKind === "iban" ||
      fieldKind === "swift" ||
      fieldKind === "bank-account-number" ||
      fieldKind === "bank-name" ||
      fieldKind === "bank-account-holder"
    ) {
      return ["bank_account"];
    }
    // Email on checkout receipt — personal_data only (not login mix).
    if (fieldKind === "email" || fieldKind === "username") {
      return ["personal_data"];
    }
    return null;
  }
  if (formType === "identity") {
    return ["personal_data", "passport"];
  }
  return null;
}
