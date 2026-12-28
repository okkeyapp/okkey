/**
 * Autofill field classification via weighted evidence scoring.
 *
 * Every signal votes for a candidate kind with a weight ({@link FIELD_SIGNAL_WEIGHTS});
 * the kind with the highest accumulated score wins, so one noisy attribute cannot
 * override consensus of the others. Signal sources (strongest first):
 * 1. SAWF-style `data-form-type`
 * 2. `autocomplete` per WHATWG (tolerating common site mistakes)
 * 3. `type`
 * 4. label / aria (explicit, wrapping, `aria-labelledby`, field-group container)
 * 5. name / id / placeholder / `formcontrolname` / `title` / `data-*`
 * 6. OTP shape (digit cells, numeric code inputs)
 * 7. position / context (optional {@link ClassifyContext})
 *
 * Ties are broken by the most explicit source. Cards and addresses use the same
 * scorer. No ML. Dictionaries are owned EN+RU (+DE tokens).
 */

import {
  ADDITIONAL_NAME,
  ADDRESS_FULL,
  APARTMENT,
  BACKUP_RECOVERY_CODE_HINT,
  BANK_ACCOUNT,
  BANK_HOLDER,
  BANK_NAME,
  BARE_NAME_TOKEN,
  BDAY_HINT,
  CC_CSC,
  CC_EXP,
  CC_EXP_MONTH,
  CC_EXP_YEAR,
  CC_NAME,
  CC_NUMBER,
  CITY,
  COUNTRY,
  CRYPTO_ADDR,
  CRYPTO_PHRASE,
  CRYPTO_PIN,
  DB_NAME,
  DB_PASS,
  DB_PORT,
  DB_SERVER,
  DB_SID,
  DB_USER,
  DENYLIST_HINT,
  EMAIL_HINT,
  EMAIL_OTP_URL as EMAIL_OTP_URL_RE,
  FAMILY_NAME,
  GIVEN_NAME,
  HOUSE,
  IBAN,
  NICKNAME_HINT,
  NON_PERSON_NAME_CONTEXT,
  TECHNICAL_ADDRESS_CONTEXT,
  TECHNICAL_NAME_CONTEXT,
  ORG_HINT,
  ORG_TITLE,
  OTP_HINT,
  PASSPORT_EXPIRY,
  PASSPORT_ISSUE,
  PASSPORT_NUMBER,
  PASSPORT_TYPE,
  PERSON_FULL_NAME_STRONG,
  POSTAL,
  SAWF_DATA_FORM_TYPE_MAP,
  SEARCH_HINT,
  SEX_HINT,
  STATE,
  STREET,
  SWIFT,
  TEL_HINT,
  USER_NAME,
  WHATWG_AUTOCOMPLETE_KIND,
  NATIONALITY,
  ISSUING_AUTH,
  BIRTH_PLACE,
  NON_OTP_CODE_HINT,
  OTP_WEAK_TOKEN,
  LOYALTY_PROVIDER,
  LOYALTY_CARD_NUMBER,
  LOYALTY_BARCODE,
  LOYALTY_EXPIRY,
  LOYALTY_CONTEXT,
  LOYALTY_FORM_HEADING,
  VEHICLE_MAKE_MODEL,
  VEHICLE_PLATE,
  VEHICLE_VIN,
  VEHICLE_INSPECTION,
  VEHICLE_POLICY,
  VEHICLE_INSURER,
  VEHICLE_INSURANCE_UNTIL,
  VEHICLE_FORM_HEADING,
  TRAVEL_TRANSPORT,
  TRAVEL_CARRIER,
  TRAVEL_TRIP,
  TRAVEL_DEPARTURE,
  TRAVEL_FROM,
  TRAVEL_TO,
  TRAVEL_BOOKING_REF,
  TRAVEL_PASSENGERS,
  TRAVEL_SEATS,
  TRAVEL_FORM_HEADING,
} from "./autofillDictionaries.ts";

/** Semantic kinds for page input classification (aligned with vault extract keys + login/otp). */
export type AutofillFieldKind =
  | "username"
  | "password"
  | "otp"
  | "email"
  | "given-name"
  | "family-name"
  | "additional-name"
  | "name"
  | "tel"
  | "bday"
  | "sex"
  | "organization"
  | "organization-title"
  | "address"
  | "street-address"
  | "address-house"
  | "address-apartment"
  | "address-level1"
  | "address-level2"
  | "postal-code"
  | "country"
  | "cc-number"
  | "cc-exp"
  | "cc-exp-month"
  | "cc-exp-year"
  | "cc-csc"
  | "cc-name"
  | "bank-name"
  | "bank-account-holder"
  | "bank-account-number"
  | "iban"
  | "swift"
  | "passport-number"
  | "passport-type"
  | "nationality"
  | "issuing-authority"
  | "birth-place"
  | "passport-issue"
  | "passport-expiry"
  | "db-server"
  | "db-port"
  | "db-name"
  | "db-username"
  | "db-password"
  | "db-sid"
  | "crypto-address"
  | "crypto-pin"
  | "crypto-passphrase"
  | "loyalty-provider"
  | "loyalty-card-number"
  | "loyalty-barcode"
  | "loyalty-expiry"
  | "vehicle-make-model"
  | "vehicle-plate"
  | "vehicle-vin"
  | "vehicle-inspection-due"
  | "vehicle-insurance-policy-number"
  | "vehicle-insurer"
  | "vehicle-insurance-valid-until"
  | "travel-transport-type"
  | "travel-carrier"
  | "travel-trip-number"
  | "travel-departure-at"
  | "travel-from"
  | "travel-to"
  | "travel-booking-reference"
  | "travel-passengers"
  | "travel-seats";

export type SpecialtyFormScope = "loyalty" | "vehicle" | "travel";

export type AutofillInputHints = {
  type: string;
  name?: string;
  id?: string;
  autocomplete?: string;
  placeholder?: string;
  ariaLabel?: string;
  labelText?: string;
  inputMode?: string;
  maxLength?: number;
  role?: string;
  /** SAWF-style hint from `data-form-type` (read when present). */
  dataFormType?: string;
  /**
   * Extra developer-facing attribute tokens (`formcontrolname`, `title`, `data-testid`, …).
   * Scored with name / id / placeholder.
   */
  attributeText?: string;
  /** Containing form/section specialty scope (never concatenated into labelText). */
  specialtyForm?: SpecialtyFormScope;
};

/** Optional DOM/context signals for ladder step 6 (position / context). */
export type ClassifyContext = {
  /** Field kinds already classified earlier in document order. */
  precedingKinds?: readonly AutofillFieldKind[];
  /** Page / form heading text (Sign in / Register / …). */
  formHeading?: string;
  /** True when this is the first text-like field immediately before a password. */
  firstTextBeforePassword?: boolean;
  /** Index among consecutive password fields (0 = first). */
  passwordIndexAmongPasswords?: number;
  /** Total consecutive password fields in the group. */
  passwordGroupSize?: number;
};

/** Re-export URL cue for callers that imported it from this module. */
export const EMAIL_OTP_URL = EMAIL_OTP_URL_RE;

const KIND_SET = new Set<string>([
  "username",
  "password",
  "otp",
  "email",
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
  "cc-number",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
  "cc-csc",
  "cc-name",
  "bank-name",
  "bank-account-holder",
  "bank-account-number",
  "iban",
  "swift",
  "passport-number",
  "passport-type",
  "nationality",
  "issuing-authority",
  "birth-place",
  "passport-issue",
  "passport-expiry",
  "db-server",
  "db-port",
  "db-name",
  "db-username",
  "db-password",
  "db-sid",
  "crypto-address",
  "crypto-pin",
  "crypto-passphrase",
  "loyalty-provider",
  "loyalty-card-number",
  "loyalty-barcode",
  "loyalty-expiry",
  "vehicle-make-model",
  "vehicle-plate",
  "vehicle-vin",
  "vehicle-inspection-due",
  "vehicle-insurance-policy-number",
  "vehicle-insurer",
  "vehicle-insurance-valid-until",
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

function asKind(value: string | undefined | null): AutofillFieldKind | null {
  if (!value || !KIND_SET.has(value)) {
    return null;
  }
  return value as AutofillFieldKind;
}

export function attrBlob(el: AutofillInputHints): string {
  return [
    el.name,
    el.id,
    el.autocomplete,
    el.placeholder,
    el.ariaLabel,
    el.labelText,
    el.attributeText,
  ]
    .filter(Boolean)
    .join(" ");
}

function labelAriaBlob(el: AutofillInputHints): string {
  return [el.labelText, el.ariaLabel].filter(Boolean).join(" ");
}

function nameIdPlaceholderBlob(el: AutofillInputHints): string {
  return [el.name, el.id, el.placeholder, el.attributeText].filter(Boolean).join(" ");
}

/**
 * Split developer identifiers into words so dictionaries with word edges match
 * (`currPass` → `curr Pass`, `neu_verify_pwd` → `neu verify pwd`, `user[email]` → `user email`).
 */
export function tokenizeHintText(text: string): string {
  return text
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/[_\-.[\]()/\\:#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function acToken(ac: string, token: string): boolean {
  return ac.split(/\s+/).some((part) => {
    const p = part.toLowerCase();
    return p === token || p.endsWith(`-${token}`) || p.startsWith(`${token}-`);
  });
}

/** Exact `autocomplete=name` (not given-name / family-name / cc-name). */
function acExactName(ac: string): boolean {
  const otherNameKinds = new Set([
    "given-name",
    "family-name",
    "additional-name",
    "cc-name",
    "username",
    "nickname",
  ]);
  return ac.split(/\s+/).some((part) => {
    const p = part.toLowerCase();
    if (p === "name") {
      return true;
    }
    return p.endsWith("-name") && !otherNameKinds.has(p);
  });
}

/** Developer identifiers and labels, tokenized so camelCase / snake_case still match word edges. */
function technicalHintText(blob: string): string {
  return `${blob} ${tokenizeHintText(blob)}`;
}

/** True when the text names a technical field («Canonical name», «ip_address», «Имя бакета»). */
export function isTechnicalNameField(blob: string): boolean {
  return (
    NON_PERSON_NAME_CONTEXT.test(blob) || TECHNICAL_NAME_CONTEXT.test(technicalHintText(blob))
  );
}

/** True when the text names a technical address («IP Address», «ipAddress», «MAC-адрес»). */
export function isTechnicalAddressField(blob: string): boolean {
  return TECHNICAL_ADDRESS_CONTEXT.test(technicalHintText(blob));
}

/**
 * Person full-name field: autocomplete=name, strong cues, or bare «Name»
 * without an entity prefix.
 */
export function isPersonFullNameField(blob: string, autocomplete = ""): boolean {
  const ac = autocomplete.trim().toLowerCase();
  if (acExactName(ac)) {
    return true;
  }
  if (isTechnicalNameField(blob)) {
    return false;
  }
  if (PERSON_FULL_NAME_STRONG.test(blob)) {
    return true;
  }
  if (
    acToken(ac, "username") ||
    acToken(ac, "nickname") ||
    ac.includes("username") ||
    USER_NAME.test(blob) ||
    NICKNAME_HINT.test(blob)
  ) {
    return false;
  }
  return BARE_NAME_TOKEN.test(blob);
}

export function isBackupOrRecoveryCodeField(input: AutofillInputHints): boolean {
  const blob = attrBlob(input);
  return BACKUP_RECOVERY_CODE_HINT.test(blob);
}

/**
 * True when the field must not show Okkey autofill UI / receive fills
 * (search, filter, captcha, comments, non-text controls, etc.).
 */
export function isDeniedAutofillField(input: AutofillInputHints): boolean {
  const type = (input.type || "text").toLowerCase();
  if (
    type === "hidden" ||
    type === "submit" ||
    type === "button" ||
    type === "checkbox" ||
    type === "radio" ||
    type === "file" ||
    type === "image" ||
    type === "reset" ||
    type === "range" ||
    type === "color" ||
    type === "search"
  ) {
    return true;
  }

  const ac = (input.autocomplete ?? "").toLowerCase().trim();
  if (
    acToken(ac, "search") ||
    ac.split(/\s+/).some((part) => part === "search" || part.endsWith("-search"))
  ) {
    return true;
  }

  // `attributeText` (title / data-*) often carries validation copy — keep it out of the denylist.
  const blob = attrBlob({ ...input, attributeText: undefined });
  const role = input.role?.toLowerCase();
  if (role === "searchbox" || role === "switch" || role === "checkbox" || role === "radio") {
    return true;
  }
  if (SEARCH_HINT.test(blob) || DENYLIST_HINT.test(blob)) {
    if (
      acToken(ac, "email") ||
      acToken(ac, "username") ||
      acToken(ac, "current-password") ||
      acToken(ac, "new-password") ||
      ac.includes("one-time") ||
      TRAVEL_BOOKING_REF.test(blob) ||
      LOYALTY_CARD_NUMBER.test(blob) ||
      VEHICLE_VIN.test(blob) ||
      VEHICLE_PLATE.test(blob)
    ) {
      return false;
    }
    return true;
  }
  return false;
}

function matchKeywordKind(blob: string): AutofillFieldKind | null {
  if (!blob) {
    return null;
  }
  // Backup/recovery before OTP so reserve codes never become otp.
  if (BACKUP_RECOVERY_CODE_HINT.test(blob)) {
    return null;
  }
  if (OTP_HINT.test(blob)) {
    return "otp";
  }
  if (CRYPTO_ADDR.test(blob)) {
    return "crypto-address";
  }
  if (CRYPTO_PHRASE.test(blob)) {
    return "crypto-passphrase";
  }
  if (CRYPTO_PIN.test(blob)) {
    return "crypto-pin";
  }
  if (EMAIL_HINT.test(blob)) {
    return "email";
  }
  if (BDAY_HINT.test(blob)) {
    return "bday";
  }
  // Loyalty before payment card — «loyalty card number» / membership must not become cc-number.
  if (LOYALTY_PROVIDER.test(blob)) {
    return "loyalty-provider";
  }
  if (LOYALTY_CARD_NUMBER.test(blob)) {
    return "loyalty-card-number";
  }
  if (LOYALTY_BARCODE.test(blob)) {
    return "loyalty-barcode";
  }
  if (LOYALTY_EXPIRY.test(blob)) {
    return "loyalty-expiry";
  }
  if (VEHICLE_VIN.test(blob)) {
    return "vehicle-vin";
  }
  if (VEHICLE_PLATE.test(blob)) {
    return "vehicle-plate";
  }
  if (VEHICLE_MAKE_MODEL.test(blob)) {
    return "vehicle-make-model";
  }
  if (VEHICLE_INSPECTION.test(blob)) {
    return "vehicle-inspection-due";
  }
  if (VEHICLE_POLICY.test(blob)) {
    return "vehicle-insurance-policy-number";
  }
  if (VEHICLE_INSURER.test(blob)) {
    return "vehicle-insurer";
  }
  if (VEHICLE_INSURANCE_UNTIL.test(blob)) {
    return "vehicle-insurance-valid-until";
  }
  if (TRAVEL_BOOKING_REF.test(blob)) {
    return "travel-booking-reference";
  }
  if (TRAVEL_TRIP.test(blob)) {
    return "travel-trip-number";
  }
  if (TRAVEL_DEPARTURE.test(blob)) {
    return "travel-departure-at";
  }
  if (TRAVEL_TRANSPORT.test(blob)) {
    return "travel-transport-type";
  }
  if (TRAVEL_CARRIER.test(blob)) {
    return "travel-carrier";
  }
  if (TRAVEL_FROM.test(blob)) {
    return "travel-from";
  }
  if (TRAVEL_TO.test(blob)) {
    return "travel-to";
  }
  if (TRAVEL_PASSENGERS.test(blob)) {
    return "travel-passengers";
  }
  if (TRAVEL_SEATS.test(blob)) {
    return "travel-seats";
  }
  if (CC_NUMBER.test(blob)) {
    // Soft remap when the same field blob also carries loyalty cues.
    if (LOYALTY_CONTEXT.test(blob)) {
      return "loyalty-card-number";
    }
    return "cc-number";
  }
  if (CC_EXP_MONTH.test(blob)) {
    return "cc-exp-month";
  }
  if (CC_EXP_YEAR.test(blob)) {
    return "cc-exp-year";
  }
  if (CC_EXP.test(blob)) {
    return "cc-exp";
  }
  if (CC_CSC.test(blob)) {
    return "cc-csc";
  }
  if (CC_NAME.test(blob)) {
    return "cc-name";
  }
  // Technical «address» (IP / MAC / wallet / server) and «name» (bucket / canonical / host)
  // fields are not postal or personal identity data. Skip only the identity kinds below;
  // non-identity kinds (cards, bank, passport, db, crypto, vehicle, …) keep their ladder.
  const technicalAddress = isTechnicalAddressField(blob);
  const technicalName = isTechnicalNameField(blob);
  if (APARTMENT.test(blob) && !technicalAddress) {
    return "address-apartment";
  }
  if (HOUSE.test(blob) && !technicalAddress) {
    return "address-house";
  }
  if (STREET.test(blob) && !technicalAddress) {
    return "street-address";
  }
  if (ADDRESS_FULL.test(blob) && !technicalAddress) {
    return "address";
  }
  if (CITY.test(blob)) {
    return "address-level2";
  }
  if (STATE.test(blob)) {
    return "address-level1";
  }
  if (POSTAL.test(blob)) {
    return "postal-code";
  }
  if (COUNTRY.test(blob)) {
    return "country";
  }
  if (IBAN.test(blob)) {
    return "iban";
  }
  if (SWIFT.test(blob)) {
    return "swift";
  }
  if (BANK_ACCOUNT.test(blob)) {
    return "bank-account-number";
  }
  if (BANK_HOLDER.test(blob)) {
    return "bank-account-holder";
  }
  if (BANK_NAME.test(blob)) {
    return "bank-name";
  }
  if (PASSPORT_NUMBER.test(blob)) {
    return "passport-number";
  }
  if (PASSPORT_TYPE.test(blob)) {
    return "passport-type";
  }
  if (NATIONALITY.test(blob)) {
    return "nationality";
  }
  if (ISSUING_AUTH.test(blob)) {
    return "issuing-authority";
  }
  if (BIRTH_PLACE.test(blob)) {
    return "birth-place";
  }
  if (PASSPORT_ISSUE.test(blob)) {
    return "passport-issue";
  }
  if (PASSPORT_EXPIRY.test(blob)) {
    return "passport-expiry";
  }
  if (DB_PASS.test(blob)) {
    return "db-password";
  }
  if (DB_USER.test(blob)) {
    return "db-username";
  }
  if (DB_NAME.test(blob)) {
    return "db-name";
  }
  if (DB_PORT.test(blob)) {
    return "db-port";
  }
  if (DB_SERVER.test(blob)) {
    return "db-server";
  }
  if (DB_SID.test(blob)) {
    return "db-sid";
  }
  if (GIVEN_NAME.test(blob) && !technicalName) {
    return "given-name";
  }
  if (FAMILY_NAME.test(blob) && !technicalName) {
    return "family-name";
  }
  if (ADDITIONAL_NAME.test(blob) && !technicalName) {
    return "additional-name";
  }
  if (TEL_HINT.test(blob)) {
    return "tel";
  }
  if (SEX_HINT.test(blob)) {
    return "sex";
  }
  if (ORG_HINT.test(blob)) {
    return "organization";
  }
  if (ORG_TITLE.test(blob)) {
    return "organization-title";
  }
  if (NICKNAME_HINT.test(blob)) {
    return "username";
  }
  if (USER_NAME.test(blob)) {
    return "username";
  }
  return null;
}

/** Signal 1: SAWF-style data-form-type. */
function classifyFromSawf(input: AutofillInputHints): AutofillFieldKind | null {
  const raw = (input.dataFormType ?? "").trim().toLowerCase();
  if (!raw) {
    return null;
  }
  if (BACKUP_RECOVERY_CODE_HINT.test(raw)) {
    return null;
  }
  const mapped = SAWF_DATA_FORM_TYPE_MAP[raw];
  return asKind(mapped);
}

/**
 * Signal 2: autocomplete (WHATWG tokens + common site mistakes).
 * Non-standard values cast no vote.
 */
function classifyFromAutocomplete(input: AutofillInputHints): AutofillFieldKind | null {
  const ac = (input.autocomplete ?? "").toLowerCase().trim();
  if (!ac || ac === "on" || ac === "off") {
    return null;
  }
  const parts = ac.split(/\s+/).filter(Boolean);
  // Prefer the last recognizable detail token (section-* / shipping / billing prefixes).
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i]!;
    if (part.startsWith("section-") || part === "shipping" || part === "billing" || part === "home" || part === "work" || part === "mobile" || part === "fax" || part === "pager") {
      continue;
    }
    // Strip optional contact type prefixes already handled; map known tokens.
    const mapped = WHATWG_AUTOCOMPLETE_KIND[part];
    if (mapped) {
      if (mapped === "otp" && isBackupOrRecoveryCodeField(input)) {
        return null;
      }
      return asKind(mapped);
    }
    // Compound: billing-email → email
    for (const [token, kind] of Object.entries(WHATWG_AUTOCOMPLETE_KIND)) {
      if (part === token || part.endsWith(`-${token}`)) {
        if (kind === "otp" && isBackupOrRecoveryCodeField(input)) {
          return null;
        }
        return asKind(kind);
      }
    }
  }
  // Partial: one-time without full one-time-code
  if (ac.includes("one-time")) {
    return isBackupOrRecoveryCodeField(input) ? null : "otp";
  }
  return null;
}

/** Signal 3: HTML input type (and strong type-adjacent cues). */
function classifyFromType(input: AutofillInputHints): AutofillFieldKind | null {
  const type = (input.type || "text").toLowerCase();
  if (type === "password") {
    return "password";
  }
  if (type === "email") {
    return "email";
  }
  if (type === "tel" && TEL_HINT.test(attrBlob(input))) {
    return "tel";
  }
  return null;
}

/**
 * Signal 7: position / context.
 * - First text field before a password → username
 * Password roles (current / new / confirm) are scored in form detection.
 */
function classifyFromPositionContext(
  input: AutofillInputHints,
  context: ClassifyContext | undefined,
): AutofillFieldKind | null {
  if (!context?.firstTextBeforePassword) {
    return null;
  }
  const type = (input.type || "text").toLowerCase();
  if (type === "text" || type === "email" || type === "tel" || type === "") {
    return type === "email" ? "email" : "username";
  }
  return null;
}

/** Signal sources, strongest (most explicit) first; the order breaks score ties. */
export type AutofillSignalSource =
  | "data-form-type"
  | "autocomplete"
  | "type"
  | "label"
  | "attributes"
  | "otp-shape"
  | "context";

const SIGNAL_SOURCE_RANK: Record<AutofillSignalSource, number> = {
  "data-form-type": 0,
  autocomplete: 1,
  type: 2,
  label: 3,
  attributes: 4,
  "otp-shape": 5,
  context: 6,
};

/**
 * Evidence weights for {@link scoreAutofillInput}. Explicit page contracts
 * (`data-form-type`, `autocomplete`, `type`) outweigh one label, but label + name
 * (+ OTP keywords / shape) together outweigh a single contradicting contract.
 */
export const FIELD_SIGNAL_WEIGHTS = {
  dataFormType: 12,
  autocomplete: 10,
  inputType: 10,
  inputModeEmail: 6,
  labelAria: 6,
  attributes: 4,
  /** Specific OTP / 2FA keyword anywhere in the field hints (beats `type=password`). */
  otpKeyword: 17,
  /** Bare «code» / «PIN» in a source that matched no other kind. */
  otpWeakToken: 3,
  /** Single-digit numeric cell of a segmented OTP group. */
  otpDigitCell: 24,
  /** Short numeric input whose hints mention code / pass / PIN. */
  otpNumericCode: 5,
  context: 2,
} as const;

export type AutofillFieldKindScore = {
  kind: AutofillFieldKind;
  score: number;
  /** Sources that voted for this kind, strongest first. */
  sources: AutofillSignalSource[];
};

type KindBallot = Map<AutofillFieldKind, AutofillFieldKindScore>;

function vote(
  ballot: KindBallot,
  kind: AutofillFieldKind | null,
  weight: number,
  source: AutofillSignalSource,
): void {
  if (!kind || weight <= 0) {
    return;
  }
  const entry = ballot.get(kind) ?? { kind, score: 0, sources: [] };
  entry.score += weight;
  if (!entry.sources.includes(source)) {
    entry.sources.push(source);
    entry.sources.sort((a, b) => SIGNAL_SOURCE_RANK[a] - SIGNAL_SOURCE_RANK[b]);
  }
  ballot.set(kind, entry);
}

function strongestSourceRank(entry: AutofillFieldKindScore): number {
  const first = entry.sources[0];
  return first ? SIGNAL_SOURCE_RANK[first] : Number.POSITIVE_INFINITY;
}

/** Keyword vote for one text source (label / attributes); weak OTP tokens only when nothing else matched. */
/** Personal-data kinds that a technical name/address cue on the same field must suppress. */
const TECHNICAL_SUPPRESSED_KINDS = new Set<AutofillFieldKind>([
  "name",
  "given-name",
  "family-name",
  "additional-name",
  "address",
  "street-address",
  // A title-bearing technical identifier (`bucket_title`) must not read as a job title.
  "organization-title",
  "organization",
]);

function voteKeywordSource(
  ballot: KindBallot,
  blob: string,
  weight: number,
  source: AutofillSignalSource,
  fullNameBlob: string,
  autocomplete: string,
  fieldIsTechnical: boolean,
): void {
  if (!blob) {
    return;
  }
  const kind = matchKeywordKind(blob);
  if (kind && fieldIsTechnical && TECHNICAL_SUPPRESSED_KINDS.has(kind)) {
    // Field-wide technical cue («MAC address» on aria) overrides a bare `address` / `name` on this source.
    return;
  }
  if (kind) {
    vote(ballot, kind, weight, source);
    return;
  }
  if (isPersonFullNameField(fullNameBlob, autocomplete)) {
    vote(ballot, "name", weight, source);
    return;
  }
  const tokens = tokenizeHintText(blob);
  if (OTP_WEAK_TOKEN.test(tokens) && !NON_OTP_CODE_HINT.test(blob)) {
    vote(ballot, "otp", FIELD_SIGNAL_WEIGHTS.otpWeakToken, source);
  }
}

const IDENTIFIER_OR_SECRET_KINDS = new Set<AutofillFieldKind>(["username", "email", "password"]);

/**
 * Score every candidate kind for a field. Ranked best-first; empty when the field is
 * denied, a backup/recovery code, or carries no recognizable evidence.
 */
export function scoreAutofillInput(
  input: AutofillInputHints,
  context?: ClassifyContext,
): AutofillFieldKindScore[] {
  if (isDeniedAutofillField(input) || isBackupOrRecoveryCodeField(input)) {
    return [];
  }
  const ballot: KindBallot = new Map();
  const w = FIELD_SIGNAL_WEIGHTS;
  const type = (input.type || "text").toLowerCase();
  const ac = input.autocomplete ?? "";

  const sawfKind = classifyFromSawf(input);
  vote(ballot, sawfKind, w.dataFormType, "data-form-type");
  const acKind = classifyFromAutocomplete(input);
  vote(ballot, acKind, w.autocomplete, "autocomplete");
  vote(ballot, classifyFromType(input), w.inputType, "type");
  if (type !== "email" && input.inputMode === "email") {
    vote(ballot, "email", w.inputModeEmail, "type");
  }

  // A technical cue anywhere on the field (label, aria, name, id, placeholder) marks the
  // whole field technical, so a bare `name=address` next to «MAC address» aria cannot vote.
  const fieldIsTechnical =
    isTechnicalNameField(attrBlob(input)) || isTechnicalAddressField(attrBlob(input));
  voteKeywordSource(
    ballot,
    labelAriaBlob(input),
    w.labelAria,
    "label",
    labelAriaBlob(input),
    "",
    fieldIsTechnical,
  );
  voteKeywordSource(
    ballot,
    nameIdPlaceholderBlob(input),
    w.attributes,
    "attributes",
    attrBlob(input),
    ac,
    fieldIsTechnical,
  );

  // OTP keywords are specific enough to beat `type=password` / a misapplied
  // `autocomplete=username`, but not an explicit non-identifier contract (tel, cc-*, …).
  const blob = attrBlob(input);
  const explicitOther = [sawfKind, acKind].some(
    (kind) => kind != null && kind !== "otp" && !IDENTIFIER_OR_SECRET_KINDS.has(kind),
  );
  if (OTP_HINT.test(blob) && !explicitOther) {
    vote(ballot, "otp", w.otpKeyword, "otp-shape");
  }
  const numeric =
    input.inputMode === "numeric" ||
    input.inputMode === "decimal" ||
    type === "tel" ||
    type === "number";
  const maxLength = input.maxLength ?? -1;
  if (numeric && maxLength === 1) {
    vote(ballot, "otp", w.otpDigitCell, "otp-shape");
  } else if (
    numeric &&
    maxLength >= 4 &&
    maxLength <= 8 &&
    /code|pass|pin|код|пин/iu.test(blob) &&
    (ballot.size === 0 || ballot.has("otp"))
  ) {
    vote(ballot, "otp", w.otpNumericCode, "otp-shape");
  }

  vote(ballot, classifyFromPositionContext(input, context), w.context, "context");

  return [...ballot.values()].sort(
    (a, b) => b.score - a.score || strongestSourceRank(a) - strongestSourceRank(b),
  );
}

const LOYALTY_SCOPE_KINDS = new Set<AutofillFieldKind>([
  "loyalty-provider",
  "loyalty-card-number",
  "loyalty-barcode",
  "loyalty-expiry",
]);
const VEHICLE_SCOPE_KINDS = new Set<AutofillFieldKind>([
  "vehicle-make-model",
  "vehicle-plate",
  "vehicle-vin",
  "vehicle-inspection-due",
  "vehicle-insurance-policy-number",
  "vehicle-insurer",
  "vehicle-insurance-valid-until",
]);
const TRAVEL_SCOPE_KINDS = new Set<AutofillFieldKind>([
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

/**
 * Resolve ambiguous bare labels («Card number», «Expiry date», «Provider», «Plate»,
 * «Valid until», «From», «To») when the containing form/section clearly belongs to a
 * specialty category. Never runs on login/checkout forms (guarded in scope detection).
 */
function refineSpecialtyFormKind(
  input: AutofillInputHints,
  kind: AutofillFieldKind | null,
): AutofillFieldKind | null {
  const scope = input.specialtyForm;
  if (!scope) {
    return kind;
  }
  const blob = attrBlob(input);
  if (scope === "loyalty") {
    if (kind === "cc-number") {
      return "loyalty-card-number";
    }
    if (kind === "cc-exp" || kind === "passport-expiry") {
      return "loyalty-expiry";
    }
    if (kind === null || kind === "name" || kind === "organization") {
      if (
        /\bcard[-_\s]*(?:number|no|id)\b|\bmember(?:ship)?\b|номер\s*карт|номер\s*участник/iu.test(
          blob,
        )
      ) {
        return "loyalty-card-number";
      }
      if (
        /\b(?:provider|program(?:me)?|store|merchant|brand|shop|retailer|issuer|company|organization)\b|провайдер|программ|магазин|сеть|бренд|компани|организац|название/iu.test(
          blob,
        )
      ) {
        return "loyalty-provider";
      }
      if (/\bqr\b|штрих|баркод/iu.test(blob)) {
        return "loyalty-barcode";
      }
      if (
        /expir|valid[-_\s]*(?:until|thru|to)|срок\s*действ|годен\s*до|действует\s*до/iu.test(blob)
      ) {
        return "loyalty-expiry";
      }
    }
    return kind;
  }
  if (scope === "vehicle") {
    if (kind === "cc-exp" || kind === "passport-expiry") {
      return "vehicle-insurance-valid-until";
    }
    if (kind === null) {
      if (/\bplate\b|\breg(?:istration)?[-_\s]*(?:number|no)\b|гос\.?\s*номер|номер\s*авто/iu.test(blob)) {
        return "vehicle-plate";
      }
      if (/\bmake\b|\bmodel\b|марк|модел/iu.test(blob)) {
        return "vehicle-make-model";
      }
      if (/inspection|\bmot\b|техосмотр/iu.test(blob)) {
        return "vehicle-inspection-due";
      }
      if (/valid[-_\s]*(?:until|thru|to)|expir|действует\s*до|срок\s*действ|годен\s*до/iu.test(blob)) {
        return "vehicle-insurance-valid-until";
      }
      if (/policy|полис/iu.test(blob)) {
        return "vehicle-insurance-policy-number";
      }
      if (/insur|страхов/iu.test(blob)) {
        return "vehicle-insurer";
      }
    }
    return kind;
  }
  if (scope === "travel") {
    if (kind === null) {
      if (
        /\b(?:ref(?:erence)?|pnr|confirmation|booking[-_\s]*code)\b|код\s*брон|номер\s*брон|бронь/iu.test(
          blob,
        )
      ) {
        return "travel-booking-reference";
      }
      if (/\boperator\b|\bcarrier\b|\bairline\b|перевозчик|авиакомпани/iu.test(blob)) {
        return "travel-carrier";
      }
      if (/\bfrom\b|откуда/iu.test(blob)) {
        return "travel-from";
      }
      if (/\bto\b|куда/iu.test(blob)) {
        return "travel-to";
      }
      if (/\bdeparture\b|отправлен|вылет/iu.test(blob)) {
        return "travel-departure-at";
      }
      if (/\bflight\b|\btrip\b|\btrain\b|рейс|поезд/iu.test(blob)) {
        return "travel-trip-number";
      }
      if (/\bseat\b|место(?!\s*рожд)/iu.test(blob)) {
        return "travel-seats";
      }
      if (/\bpassenger|\btraveller|\btraveler|пассажир/iu.test(blob)) {
        return "travel-passengers";
      }
    }
    return kind;
  }
  return kind;
}

/**
 * Classify a page input for autofill (login + personal / finance / docs / db / crypto).
 * Returns null when the field is not a known autofill target.
 *
 * Highest weighted score wins ({@link scoreAutofillInput}); kinds backed by explicit
 * contracts (`data-form-type` / `autocomplete` / `type`) are not remapped by
 * specialty-form scope, matching the explicit-contract semantics callers rely on.
 */
export function classifyAutofillInput(
  input: AutofillInputHints,
  context?: ClassifyContext,
): AutofillFieldKind | null {
  const ranked = scoreAutofillInput(input, context);
  const top = ranked[0];
  const residualOtpOnly =
    top?.kind === "otp" &&
    top.sources.every((source) => source === "otp-shape") &&
    top.score < FIELD_SIGNAL_WEIGHTS.otpKeyword;
  if (!top || residualOtpOnly) {
    if (isDeniedAutofillField(input) || isBackupOrRecoveryCodeField(input)) {
      return null;
    }
    // Specialty form scope fallback for bare labels (e.g. «Provider», «Plate», «Valid until»).
    return refineSpecialtyFormKind(input, null) ?? top?.kind ?? null;
  }

  const explicit = top.sources.some(
    (source) => source === "data-form-type" || source === "autocomplete",
  );
  const blob = attrBlob(input);
  if (top.kind === "password") {
    // DB / crypto secrets typed as password (no explicit autocomplete contract).
    if (!explicit) {
      if (DB_PASS.test(blob)) {
        return "db-password";
      }
      if (CRYPTO_PHRASE.test(blob)) {
        return "crypto-passphrase";
      }
      if (CRYPTO_PIN.test(blob)) {
        return "crypto-pin";
      }
    }
    return "password";
  }
  if (top.kind === "username" && !explicit) {
    // Label «User» + name=db_user → database username.
    if (DB_USER.test(nameIdPlaceholderBlob(input)) || DB_USER.test(blob)) {
      return "db-username";
    }
  }
  if (explicit || top.sources[0] === "type") {
    return top.kind;
  }
  return refineSpecialtyFormKind(input, top.kind);
}

/** Login-oriented classification (email → username for fill buckets). */
export function classifyLoginInput(
  input: AutofillInputHints,
  context?: ClassifyContext,
): "username" | "password" | "otp" | null {
  const kind = classifyAutofillInput(input, context);
  if (kind === "password" || kind === "otp") {
    return kind;
  }
  if (kind === "username" || kind === "email" || kind === "db-username") {
    return "username";
  }
  return null;
}

/** Nearby label / heading text to the left or above the input. */
function nearbyLabelText(el: HTMLInputElement): string {
  const parts: string[] = [];
  const dataLabel =
    el.getAttribute("data-label") ||
    el.getAttribute("data-field-label") ||
    el.dataset?.label ||
    "";
  if (dataLabel) {
    parts.push(dataLabel);
  }
  try {
    const prev = el.previousElementSibling;
    if (prev && /^(LABEL|SPAN|DIV|P|STRONG|B)$/i.test(prev.tagName)) {
      const text = prev.textContent?.trim() ?? "";
      if (text && text.length < 120) {
        parts.push(text);
      }
    }
    const fieldset = el.closest("fieldset");
    const legend = fieldset?.querySelector(":scope > legend");
    // A legend names the whole group; only use it when it labels this single field,
    // otherwise «Two-factor authentication» would turn every password in it into OTP.
    if (legend?.textContent && fieldset && countLabelableInputs(fieldset) === 1) {
      parts.push(legend.textContent);
    }
  } catch {
    /* ignore */
  }
  return parts.join(" ").trim();
}

/**
 * Field-group containers used by common UI kits (Ant Design / NG-ZORRO, Bootstrap,
 * Material, Element, Vuetify, generic BEM) — labels inside are often not linked via `for`.
 */
const FIELD_GROUP_SELECTOR = [
  "nz-form-item",
  ".ant-form-item",
  ".form-group",
  ".form-row",
  ".form-field",
  ".form-item",
  ".form-control-group",
  ".control-group",
  ".field",
  ".input-group",
  "mat-form-field",
  ".mat-form-field",
  ".mat-mdc-form-field",
  ".MuiFormControl-root",
  ".el-form-item",
  ".v-input",
  "[class*='form-group']",
  "[class*='form-item']",
  "[class*='form-field']",
  "[class*='field-group']",
  "[class*='input-group']",
  "tr",
].join(", ");

/** Label-like wrappers when no `<label>` element exists in the group. */
const LABEL_LIKE_SELECTOR = [
  "nz-form-label",
  ".ant-form-item-label",
  ".control-label",
  ".col-form-label",
  ".form-label",
  ".field-label",
  ".input-label",
  "[class*='label-row']",
  "[class*='__label']",
  "[class*='-label']",
].join(", ");

const MAX_FIELD_GROUP_DEPTH = 5;
const MAX_LABEL_TEXT_LENGTH = 120;

function isLabelableInput(node: Element): boolean {
  if (!isHtmlInputElement(node)) {
    return false;
  }
  const type = (node.type || "text").toLowerCase();
  return !["hidden", "submit", "button", "reset", "image", "checkbox", "radio"].includes(type);
}

function countLabelableInputs(scope: Element): number {
  return Array.from(scope.querySelectorAll("input")).filter(isLabelableInput).length;
}

/** First labelable input that follows `node` inside `scope` in document order. */
function nextLabelableInput(node: Element, scope: Element): Element | null {
  const inputs = Array.from(scope.querySelectorAll("input")).filter(isLabelableInput);
  return (
    inputs.find(
      (input) =>
        Boolean(node.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !node.contains(input),
    ) ?? null
  );
}

/**
 * Text of an unlinked `<label>` (or label-like wrapper / table cell) in the nearest
 * field-group container that has one (inner wrappers such as `ant-form-item-control` are
 * skipped). In multi-input groups a label only belongs to the input it precedes.
 */
function fieldGroupLabelText(el: HTMLInputElement): string {
  let cursor: Element | null = el.parentElement;
  for (let depth = 0; cursor && depth < MAX_FIELD_GROUP_DEPTH; depth += 1) {
    if (cursor.tagName === "FORM" || cursor === el.ownerDocument.body) {
      break;
    }
    if (cursor.matches(FIELD_GROUP_SELECTOR)) {
      const text = containerLabelText(el, cursor);
      if (text) {
        return text;
      }
    }
    cursor = cursor.parentElement;
  }
  return "";
}

function containerLabelText(el: HTMLInputElement, container: Element): string {
  const single = countLabelableInputs(container) === 1;
  const belongsToField = (candidate: Element): boolean => {
    if (candidate.contains(el)) {
      return false;
    }
    const target = candidate.getAttribute("for");
    if (target && target !== el.id) {
      return false;
    }
    return single || nextLabelableInput(candidate, container) === el;
  };
  const readText = (candidates: Element[]): string => {
    for (const candidate of candidates) {
      if (!belongsToField(candidate)) {
        continue;
      }
      const text = candidate.textContent?.replace(/\s+/g, " ").trim() ?? "";
      if (text && text.length < MAX_LABEL_TEXT_LENGTH) {
        return text;
      }
    }
    return "";
  };
  const labels = readText(Array.from(container.querySelectorAll("label")));
  if (labels) {
    return labels;
  }
  if (container.tagName === "TR") {
    const cells = Array.from(container.children).filter((cell) => !cell.contains(el));
    return readText(cells);
  }
  return readText(Array.from(container.querySelectorAll(LABEL_LIKE_SELECTOR)));
}

/** Developer-facing attributes that name the field (Angular / test ids / tooltips). */
const FIELD_NAME_ATTRIBUTES = [
  "formcontrolname",
  "ng-model",
  "v-model",
  "title",
  "data-testid",
  "data-test",
  "data-test-id",
  "data-qa",
  "data-cy",
  "data-field",
  "data-field-name",
  "data-name",
  "data-input",
] as const;

const MAX_ATTRIBUTE_VALUE_LENGTH = 80;

function collectAttributeText(el: HTMLInputElement): string {
  const parts: string[] = [];
  for (const attr of FIELD_NAME_ATTRIBUTES) {
    const value = el.getAttribute(attr)?.trim();
    if (value && value.length <= MAX_ATTRIBUTE_VALUE_LENGTH) {
      parts.push(tokenizeHintText(value));
    }
  }
  return parts.join(" ");
}

/**
 * Query fillable inputs under root, including open shadow roots (cheap BFS).
 * Same-origin iframes stay out of scope — routed by their own content script.
 * Closed shadow roots are not accessible from a content script and are not pierced.
 */
function isHtmlInputElement(el: unknown): el is HTMLInputElement {
  // Prefer tagName — `instanceof` can fail across content-script / page Xray realms (Firefox).
  if (!el || typeof el !== "object") {
    return false;
  }
  if (el instanceof HTMLInputElement) {
    return true;
  }
  const tag = (el as { tagName?: string }).tagName;
  return typeof tag === "string" && tag.toUpperCase() === "INPUT";
}

function isElementNode(el: unknown): el is Element {
  if (!el || typeof el !== "object") {
    return false;
  }
  if (el instanceof Element) {
    return true;
  }
  return (el as { nodeType?: number }).nodeType === 1;
}

export function queryAutofillInputs(root: ParentNode): HTMLInputElement[] {
  const found: HTMLInputElement[] = [];
  const visit = (node: ParentNode): void => {
    const list =
      typeof (node as ParentNode & { querySelectorAll?: unknown }).querySelectorAll === "function"
        ? Array.from((node as ParentNode).querySelectorAll("input"))
        : [];
    for (const el of list) {
      // Do not require `instanceof Element` — Firefox Xray wrappers from open shadow
      // querySelectorAll can fail that check while still exposing tagName/value.
      if (isHtmlInputElement(el)) {
        found.push(el);
      }
    }
    const hosts =
      typeof (node as ParentNode & { querySelectorAll?: unknown }).querySelectorAll === "function"
        ? Array.from((node as ParentNode).querySelectorAll("*"))
        : [];
    for (const host of hosts) {
      if (!isElementNode(host)) {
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

function collectRawInputHints(el: HTMLInputElement): AutofillInputHints {
  let labelText = "";
  try {
    if (el.labels && el.labels.length > 0) {
      labelText = Array.from(el.labels)
        .map((label) => label.textContent ?? "")
        .join(" ");
    }
  } catch {
    /* labels may throw in odd DOM */
  }
  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy) {
    const extra = labelledBy
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "")
      .join(" ");
    labelText = `${labelText} ${extra}`.trim();
  }
  const nearby = nearbyLabelText(el);
  if (nearby) {
    labelText = `${labelText} ${nearby}`.trim();
  }
  if (!labelText) {
    try {
      labelText = fieldGroupLabelText(el);
    } catch {
      /* ignore */
    }
  }
  const attributeText = collectAttributeText(el);
  // Content script rewrites autocomplete to suppress the browser UI while preserving the
  // original page value (empty string = the page had none) on data-okkey-autocomplete.
  // Once that marker exists the live attribute is Okkey's own write, never a page signal.
  const autocompleteMarker = el.getAttribute("data-okkey-autocomplete");
  const okkeyRewrote = autocompleteMarker !== null;
  const autocompleteAttr = okkeyRewrote
    ? undefined
    : el.getAttribute("autocomplete")?.trim() || undefined;
  const autocompleteIdl = okkeyRewrote ? undefined : el.autocomplete?.trim() || undefined;
  const autocompletePreserved = autocompleteMarker?.trim() || undefined;
  const pickAutocomplete = (...candidates: Array<string | undefined>): string | undefined => {
    for (const candidate of candidates) {
      if (candidate && candidate !== "on" && candidate !== "off") {
        return candidate;
      }
    }
    return candidates.find((candidate) => Boolean(candidate));
  };
  const autocomplete = pickAutocomplete(
    autocompleteAttr,
    autocompleteIdl,
    autocompletePreserved,
  );

  const dataFormType =
    el.getAttribute("data-form-type")?.trim() ||
    el.getAttribute("data-formtype")?.trim() ||
    undefined;

  return {
    type: el.type,
    name: el.name,
    id: el.id,
    autocomplete,
    placeholder: el.placeholder,
    ariaLabel: el.getAttribute("aria-label") ?? undefined,
    labelText: labelText || undefined,
    inputMode: el.inputMode,
    maxLength: el.maxLength,
    role: el.getAttribute("role") ?? undefined,
    dataFormType,
    ...(attributeText ? { attributeText } : {}),
  };
}

function headingMetaForSpecialtyScope(scope: Element): string {
  const parts: string[] = [];
  const push = (text: string | null | undefined) => {
    const trimmed = text?.trim() ?? "";
    if (trimmed && trimmed.length < 160) {
      parts.push(trimmed);
    }
  };
  push(scope.id);
  push(scope.getAttribute("name"));
  push(scope.getAttribute("aria-label"));
  try {
    const headings = scope.querySelectorAll(
      "h1, h2, h3, h4, h5, h6, legend, [role='heading'], .form-title",
    );
    for (const h of Array.from(headings).slice(0, 3)) {
      push(h.textContent);
    }
    if (scope.tagName === "FORM") {
      const prev = scope.previousElementSibling;
      if (prev && (/^H[1-6]$/i.test(prev.tagName) || prev.getAttribute("role") === "heading")) {
        push(prev.textContent);
      }
      const section = scope.closest("section, fieldset");
      const sectionHeading = section?.querySelector(
        ":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > legend",
      );
      push(sectionHeading?.textContent);
    }
  } catch {
    /* ignore */
  }
  return parts.join(" ");
}

function detectSpecialtyFormForElement(el: HTMLInputElement): SpecialtyFormScope | undefined {
  try {
    const scope =
      el.form ?? el.closest("form") ?? el.closest("fieldset") ?? el.closest("section");
    if (!scope || scope === el.ownerDocument.body || scope === el.ownerDocument.documentElement) {
      return undefined;
    }
    const siblings = Array.from(scope.querySelectorAll("input")).filter(
      (node): node is HTMLInputElement => node instanceof HTMLInputElement,
    );
    // Disqualify login/register and payment-card checkout forms from specialty remapping.
    let siblingScope: SpecialtyFormScope | undefined;
    for (const sib of siblings) {
      if (sib.type.toLowerCase() === "password") {
        return undefined;
      }
      const rawKind = classifyAutofillInput(collectRawInputHints(sib));
      if (rawKind === "password" || rawKind === "cc-csc") {
        return undefined;
      }
      if (!siblingScope && rawKind) {
        if (LOYALTY_SCOPE_KINDS.has(rawKind)) {
          siblingScope = "loyalty";
        } else if (VEHICLE_SCOPE_KINDS.has(rawKind)) {
          siblingScope = "vehicle";
        } else if (TRAVEL_SCOPE_KINDS.has(rawKind)) {
          siblingScope = "travel";
        }
      }
    }
    const meta = headingMetaForSpecialtyScope(scope);
    if (meta) {
      if (LOYALTY_FORM_HEADING.test(meta)) {
        return "loyalty";
      }
      if (VEHICLE_FORM_HEADING.test(meta)) {
        return "vehicle";
      }
      if (TRAVEL_FORM_HEADING.test(meta)) {
        return "travel";
      }
    }
    return siblingScope;
  } catch {
    return undefined;
  }
}

export function collectInputHints(el: HTMLInputElement): AutofillInputHints {
  const hints = collectRawInputHints(el);
  const specialtyForm = detectSpecialtyFormForElement(el);
  if (specialtyForm) {
    hints.specialtyForm = specialtyForm;
  }
  return hints;
}

export function collectPageFieldKinds(root: ParentNode): AutofillFieldKind[] {
  const kinds = new Set<AutofillFieldKind>();
  for (const node of queryAutofillInputs(root)) {
    const kind = classifyAutofillInput(collectInputHints(node));
    if (kind) {
      kinds.add(kind);
    }
  }
  return [...kinds];
}

/**
 * Field kinds sent to the autofill suggestion query.
 * When a field is focused, only that field's kind is used so sibling inputs
 * cannot mix suggestion types.
 */
export function suggestionFieldKindsForFocus(
  focusedKind: AutofillFieldKind | null | undefined,
  pageKinds: readonly AutofillFieldKind[],
): AutofillFieldKind[] {
  if (focusedKind) {
    return [focusedKind];
  }
  return [...pageKinds];
}

/**
 * Extra OTP detection when classify returns null but the page is clearly an
 * email-OTP / 2FA step (URL + numeric/text code field).
 */
export function looksLikeEmailOtpField(input: AutofillInputHints, pageUrl: string): boolean {
  if (isBackupOrRecoveryCodeField(input)) {
    return false;
  }
  if (classifyAutofillInput(input) === "otp") {
    return true;
  }
  if (!EMAIL_OTP_URL.test(pageUrl)) {
    return false;
  }
  const type = (input.type || "text").toLowerCase();
  if (type !== "text" && type !== "tel" && type !== "number" && type !== "password") {
    return false;
  }
  if (isDeniedAutofillField(input)) {
    return false;
  }
  const blob = attrBlob(input);
  const numeric =
    input.inputMode === "numeric" ||
    input.inputMode === "decimal" ||
    type === "tel" ||
    type === "number";
  return numeric || OTP_HINT.test(blob) || /pass(?:word|code)|code/i.test(blob);
}

/**
 * Resolve the focused field kind for suggestion queries, including email-OTP URL fallback.
 */
export function resolveFocusedAutofillKind(
  input: AutofillInputHints,
  pageUrl?: string,
): AutofillFieldKind | null {
  const kind = classifyAutofillInput(input);
  if (kind) {
    return kind;
  }
  if (pageUrl && looksLikeEmailOtpField(input, pageUrl)) {
    return "otp";
  }
  return null;
}
