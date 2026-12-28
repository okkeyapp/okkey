export const AUTOFILL_MSG = {
  query: "okkey.autofill.query",
  fill: "okkey.autofill.fill",
  unlock: "okkey.autofill.unlock",
  unlocked: "okkey.autofill.unlocked",
  save: "okkey.autofill.save",
  saveOffer: "okkey.autofill.saveOffer",
  saveContext: "okkey.autofill.saveContext",
  /** Draft ItemPlaintext for the save/update key-form (pencil). */
  saveFormDraft: "okkey.autofill.saveFormDraft",
  /** Persist full key-form item (create or update). */
  saveFormCommit: "okkey.autofill.saveFormCommit",
  /** Login items eligible as "Sign in with" link targets (picker). */
  loginLinkTargets: "okkey.autofill.loginLinkTargets",
  siteIcon: "okkey.autofill.siteIcon",
  openAndFill: "okkey.autofill.openAndFill",
  applyFill: "okkey.autofill.applyFill",
  /** Persist save offer across post-login redirects (per tab). */
  pendingSaveSet: "okkey.autofill.pendingSave.set",
  pendingSaveGet: "okkey.autofill.pendingSave.get",
  pendingSaveClear: "okkey.autofill.pendingSave.clear",
  /** Explicit save-prompt dismiss (X) — do not restore after redirect. */
  pendingSaveDismiss: "okkey.autofill.pendingSave.dismiss",
  /**
   * @deprecated No-op. Destination pointer/key used to mark interacted and killed restore.
   */
  pendingSaveMarkInteracted: "okkey.autofill.pendingSave.markInteracted",
  /** Multi-step login: stage chosen credential for same-origin next step. */
  pendingFillSet: "okkey.autofill.pendingFill.set",
  pendingFillGet: "okkey.autofill.pendingFill.get",
  pendingFillClear: "okkey.autofill.pendingFill.clear",
} as const;

export type AutofillPendingSavePayload = {
  username: string;
  password: string;
  /** Page URL where credentials were captured (login/register form). */
  captureUrl: string;
  /**
   * Website URL to store on the Login item (login form URL, or site home for register).
   * Survives post-login redirects — never use the destination URL.
   */
  websiteUrl: string;
  /** Form intent at capture time (`login` | `register` | …). */
  formType?: string;
  /** Best-effort: page used OAuth / “Continue with …” at capture time. */
  oauthDetected?: boolean;
  /** Best-effort IdP label from the OAuth CTA (e.g. "Google") for picker preselection. */
  oauthProviderHint?: string;
  /** Optional "Sign in with" target chosen in the save UI (encrypted payload). */
  linkedAccountItemId?: string;
  createdAt: number;
  /**
   * Explicit dismiss (X) before/after redirect — do not restore the offer.
   * Ordinary clicks/typing on the destination must NOT set this (that killed restore).
   * Prefer `pendingSaveClear` on dismiss; this flag is a belt-and-suspenders signal.
   */
  dismissed?: boolean;
  /**
   * @deprecated Use `dismissed` / clear. Kept for session payloads written by older builds.
   * Treated like `dismissed` when reading.
   */
  interacted?: boolean;
  /** Fingerprint of the last shown offer (dedupe re-query after redirect). */
  offeredKey?: string;
};

export type AutofillSuggestion = {
  itemId: string;
  title: string;
  username: string;
  /** Vault category id (`login`, `personal_data`, …). */
  categoryId?: string;
  /**
   * Login-only: stored vault favicon as a data URL.
   * Non-login categories render category color+glyph in the content script.
   */
  iconUrl?: string;
  /** Distinguishes expanded rows (e.g. multiple emails from one personal_data item). */
  suggestionKey?: string;
  /** Merge into fill values when this row is chosen (e.g. a specific email). */
  fillOverrides?: Record<string, string>;
  /** Linked-account ("Sign in with") resolution for login suggestions. */
  linkStatus?: "none" | "ok" | "lost";
  /**
   * Multi-step continuation: this item was chosen on a prior same-origin step.
   * Content script may auto-apply on password/OTP focus after the user gesture.
   */
  preferredForMultiStep?: boolean;
};

export type AutofillQueryResponse =
  | { status: "signed-out" }
  | { status: "locked" }
  | { status: "ok"; suggestions: AutofillSuggestion[] };

export type AutofillFillValues = Record<string, string>;

export type AutofillFillResponse =
  | { status: "signed-out" }
  | { status: "locked" }
  | { status: "not-found" }
  | {
      status: "ok";
      fill: {
        username: string;
        password: string;
        totp?: string;
        categoryId: string;
        values: AutofillFillValues;
      };
    };

export type AutofillSaveResponse =
  | { status: "signed-out" }
  | { status: "locked" }
  | { status: "exists" }
  | { status: "error"; message: string }
  | { status: "ok"; itemId: string };

/** Fields that differ between the pending credentials and the matched vault item. */
export type AutofillUpdateFieldKey = "login" | "password" | "url" | "url-add";

/** Decide whether to offer save, update an existing URL-match login, or stay silent. */
export type AutofillSaveOfferResponse =
  | { status: "signed-out" }
  | { status: "locked" }
  | { status: "none" }
  | { status: "save" }
  | {
      status: "update";
      itemId: string;
      title: string;
      iconUrl?: string;
      /** Saved username of the existing record (shown to disambiguate accounts). */
      username?: string;
      /** Labels of fields that will actually change (login / password / url). */
      changedFields: AutofillUpdateFieldKey[];
    };

export type AutofillSaveVaultOption = {
  vaultId: string;
  name: string;
  icon: string;
  isPersonal: boolean;
};

export type AutofillSaveContextResponse =
  | { status: "signed-out" }
  | { status: "locked" }
  | {
      status: "ok";
      workspaceId: string;
      workspaceName: string;
      vaults: AutofillSaveVaultOption[];
      defaultVaultId: string;
    };

export type AutofillOpenAndFillResponse =
  | { status: "signed-out" }
  | { status: "locked" }
  | { status: "error"; message: string }
  | { status: "ok" };

/** Form intent from content-script heuristics (`login` | `register` | …). */
export type AutofillFormTypeMessage =
  | "login"
  | "register"
  | "checkout"
  | "identity"
  | "search"
  | "unknown";

export type AutofillQueryMessage = {
  type: typeof AUTOFILL_MSG.query;
  pageUrl: string;
  /** Detected semantic field kinds on the page / focused form (drives non-login suggestions). */
  fieldKinds?: string[];
  /** Form-type heuristics — filters categories (e.g. login never suggests personal_data). */
  formType?: AutofillFormTypeMessage;
};

export type AutofillFillMessage = {
  type: typeof AUTOFILL_MSG.fill;
  itemId: string;
  pageUrl: string;
  fillOverrides?: Record<string, string>;
  /**
   * When true (OTP field focus), return TOTP only — omit vault password from the payload
   * so page scripts never receive it for an OTP-only fill.
   */
  otpOnly?: boolean;
};

export type AutofillUnlockMessage = {
  type: typeof AUTOFILL_MSG.unlock;
};

export type AutofillUnlockedMessage = {
  type: typeof AUTOFILL_MSG.unlocked;
};

export type AutofillSaveMessage = {
  type: typeof AUTOFILL_MSG.save;
  pageUrl: string;
  websiteUrl: string;
  title: string;
  username: string;
  password: string;
  vaultId?: string;
  /** When set, update this existing login instead of creating a new one. */
  itemId?: string;
  /**
   * Explicit opt-in to create a new login even when the site already has a saved one.
   * Ignored when `itemId` is set.
   */
  forceCreate?: boolean;
  /** Optional "Sign in with" login item id stored in encrypted plaintext. */
  linkedAccountItemId?: string;
  /** Allow create/update without a password when OAuth was detected. */
  oauthDetected?: boolean;
};

export type AutofillSaveOfferMessage = {
  type: typeof AUTOFILL_MSG.saveOffer;
  /** Capture-time page URL (for matching existing logins). */
  pageUrl: string;
  /** Website URL that would be written on save (compared for update offers). */
  websiteUrl: string;
  username: string;
  password: string;
  /** Best-effort OAuth / social sign-in detection at capture time. */
  oauthDetected?: boolean;
  /** Best-effort IdP label from the OAuth CTA (e.g. "Google"). */
  oauthProviderHint?: string;
};

export type AutofillSaveContextMessage = {
  type: typeof AUTOFILL_MSG.saveContext;
};

export type AutofillSaveFormDraftMessage = {
  type: typeof AUTOFILL_MSG.saveFormDraft;
  kind: "create" | "update";
  title: string;
  username: string;
  password: string;
  websiteUrl: string;
  vaultId?: string;
  itemId?: string;
  linkedAccountItemId?: string;
  oauthDetected?: boolean;
  oauthProviderHint?: string;
};

/** JSON-serializable login item draft for the key-form overlay. */
export type AutofillSaveFormDraftItem = {
  itemId: string;
  vaultId: string;
  title: string;
  categoryId: string;
  createdAtMs: number;
  updatedAtMs: number;
  schemaVersion: number;
  sections: unknown[];
  fields: unknown[];
  tags?: string[];
  faviconId?: string;
  faviconSource?: string;
  linkedAccountItemId?: string;
};

export type AutofillLoginLinkTarget = {
  itemId: string;
  title: string;
  iconUrl?: string;
  /** Non-secret website URLs for provider matching in the save picker. */
  websiteUrls?: string[];
  /** Non-secret username/email for identifying which account was used. */
  username?: string;
};

export type AutofillSaveFormDraftResponse =
  | { status: "signed-out" }
  | { status: "locked" }
  | { status: "error"; message: string }
  | {
      status: "ok";
      kind: "create" | "update";
      item: AutofillSaveFormDraftItem;
      workspaceName: string;
      vaults: AutofillSaveVaultOption[];
      /** Login items for the "Sign in with" picker (excludes the draft item). */
      loginLinkTargets: AutofillLoginLinkTarget[];
    };

export type AutofillLoginLinkTargetsMessage = {
  type: typeof AUTOFILL_MSG.loginLinkTargets;
  excludeItemId?: string;
};

export type AutofillLoginLinkTargetsResponse =
  | { status: "signed-out" }
  | { status: "locked" }
  | { status: "ok"; targets: AutofillLoginLinkTarget[] };

export type AutofillSaveFormCommitMessage = {
  type: typeof AUTOFILL_MSG.saveFormCommit;
  kind: "create" | "update";
  item: AutofillSaveFormDraftItem;
};

export type AutofillSiteIconMessage = {
  type: typeof AUTOFILL_MSG.siteIcon;
  /** Primary website URL written on save (same lookup as post-save favicon upload). */
  websiteUrl: string;
  /** Extra lookup URLs (capture form URL → origin → eTLD+1 via API expand). */
  urls?: string[];
};

export type AutofillSiteIconResponse =
  | { status: "signed-out" | "locked" | "missing" }
  | { status: "ok"; iconUrl: string };

export type AutofillOpenAndFillMessage = {
  type: typeof AUTOFILL_MSG.openAndFill;
  itemId: string;
  url: string;
};

export type AutofillApplyFillMessage = {
  type: typeof AUTOFILL_MSG.applyFill;
  itemId: string;
  pageUrl: string;
};

export type AutofillPendingSaveSetMessage = {
  type: typeof AUTOFILL_MSG.pendingSaveSet;
  username: string;
  password: string;
  captureUrl: string;
  websiteUrl: string;
  formType?: string;
  oauthDetected?: boolean;
  oauthProviderHint?: string;
  linkedAccountItemId?: string;
};

export type AutofillPendingSaveGetMessage = {
  type: typeof AUTOFILL_MSG.pendingSaveGet;
};

export type AutofillPendingSaveClearMessage = {
  type: typeof AUTOFILL_MSG.pendingSaveClear;
};

export type AutofillPendingSaveDismissMessage = {
  type: typeof AUTOFILL_MSG.pendingSaveDismiss;
};

export type AutofillPendingSaveMarkInteractedMessage = {
  type: typeof AUTOFILL_MSG.pendingSaveMarkInteracted;
  currentUrl: string;
};

export type AutofillPendingSaveGetResponse =
  | { status: "none" }
  | { status: "ok"; pending: AutofillPendingSavePayload };

export type AutofillPendingFillSetMessage = {
  type: typeof AUTOFILL_MSG.pendingFillSet;
  itemId: string;
  pageUrl: string;
};

export type AutofillPendingFillGetMessage = {
  type: typeof AUTOFILL_MSG.pendingFillGet;
  pageUrl: string;
};

export type AutofillPendingFillClearMessage = {
  type: typeof AUTOFILL_MSG.pendingFillClear;
};

export type AutofillPendingFillPayload = {
  itemId: string;
  origin: string;
  pageUrl: string;
  createdAt: number;
};

export type AutofillPendingFillGetResponse =
  | { status: "none" }
  | { status: "ok"; pending: AutofillPendingFillPayload };

export type AutofillRuntimeMessage =
  | AutofillQueryMessage
  | AutofillFillMessage
  | AutofillUnlockMessage
  | AutofillUnlockedMessage
  | AutofillSaveMessage
  | AutofillSaveOfferMessage
  | AutofillSaveContextMessage
  | AutofillSaveFormDraftMessage
  | AutofillSaveFormCommitMessage
  | AutofillLoginLinkTargetsMessage
  | AutofillSiteIconMessage
  | AutofillOpenAndFillMessage
  | AutofillApplyFillMessage
  | AutofillPendingSaveSetMessage
  | AutofillPendingSaveGetMessage
  | AutofillPendingSaveClearMessage
  | AutofillPendingSaveDismissMessage
  | AutofillPendingSaveMarkInteractedMessage
  | AutofillPendingFillSetMessage
  | AutofillPendingFillGetMessage
  | AutofillPendingFillClearMessage;
