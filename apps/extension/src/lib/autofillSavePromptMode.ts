import type { AutofillUpdateFieldKey } from "./autofillMessages";

/** Save popup mode: save as a separate login, or overwrite the matched one. */
export type SavePromptMode = "create" | "update";

/** Existing saved login that an "update" offer points at. */
export type SavePromptExistingRecord = {
  itemId: string;
  title: string;
  username?: string;
};

/** Per-mode UI data that must survive switching back and forth. */
export type SavePromptModeDraft = {
  title?: string;
  vaultId?: string;
};

export type SavePromptModeState = {
  mode: SavePromptMode;
  /** Set only when the offer resolved as "update" (the site already has a matching login). */
  existing: SavePromptExistingRecord | null;
  changedFields: readonly AutofillUpdateFieldKey[];
  drafts: Partial<Record<SavePromptMode, SavePromptModeDraft>>;
};

/**
 * Safe default: "update" only when the login matches and only the password differs.
 * Any login change, empty login or URL-only change defaults to "create" so an existing
 * record is never overwritten by accident.
 */
export function defaultSavePromptMode(input: {
  changedFields: readonly AutofillUpdateFieldKey[];
  username: string;
}): SavePromptMode {
  if (!input.username.trim()) {
    return "create";
  }
  if (input.changedFields.includes("login")) {
    return "create";
  }
  // "Update" only when the password is the single changed field.
  const onlyPasswordChanged =
    input.changedFields.includes("password") &&
    input.changedFields.every((field) => field === "password");
  return onlyPasswordChanged ? "update" : "create";
}

/** Initial state for an offer. `existing === null` is a plain create offer (no switch). */
export function createSavePromptModeState(input: {
  existing: SavePromptExistingRecord | null;
  changedFields?: readonly AutofillUpdateFieldKey[];
  username: string;
}): SavePromptModeState {
  const changedFields = input.changedFields ?? [];
  return {
    mode: input.existing
      ? defaultSavePromptMode({ changedFields, username: input.username })
      : "create",
    existing: input.existing,
    changedFields,
    drafts: {},
  };
}

/** The mode switch is shown only when an existing match is known. */
export function hasSavePromptModeSwitch(state: SavePromptModeState): boolean {
  return state.existing !== null;
}

/**
 * Switch mode, remembering the current mode's draft and returning the target mode's draft.
 * Without an existing record the state never leaves "create".
 */
export function switchSavePromptMode(
  state: SavePromptModeState,
  next: SavePromptMode,
  currentDraft: SavePromptModeDraft = {},
): { state: SavePromptModeState; restored: SavePromptModeDraft } {
  if (next === state.mode || (next === "update" && !state.existing)) {
    return { state, restored: state.drafts[state.mode] ?? currentDraft };
  }
  const drafts = { ...state.drafts, [state.mode]: { ...currentDraft } };
  return {
    state: { ...state, mode: next, drafts },
    restored: drafts[next] ?? {},
  };
}

export type SaveConfirmInput = {
  pageUrl: string;
  websiteUrl: string;
  title: string;
  username: string;
  password: string;
  vaultId?: string;
  linkedAccountItemId?: string;
  oauthDetected?: boolean;
};

export type SaveConfirmRequest = SaveConfirmInput & {
  itemId?: string;
  forceCreate?: boolean;
};

/** Message payload (without `type`) the confirm action sends for the current mode. */
export function buildSaveConfirmRequest(
  state: SavePromptModeState,
  input: SaveConfirmInput,
): SaveConfirmRequest {
  const { vaultId, ...rest } = input;
  if (state.mode === "update" && state.existing) {
    return {
      ...rest,
      title: state.existing.title || input.title,
      itemId: state.existing.itemId,
    };
  }
  return {
    ...rest,
    ...(vaultId ? { vaultId } : {}),
    // Explicit opt-in only when a saved login exists; plain create offers keep the guard.
    ...(state.existing ? { forceCreate: true } : {}),
  };
}

export type SaveFormQueryInput = {
  title: string;
  username: string;
  password: string;
  websiteUrl: string;
  vaultId?: string;
};

export type SaveFormQuery = SaveFormQueryInput & {
  kind: SavePromptMode;
  itemId?: string;
};

/** Pencil/edit form query for the currently selected mode. */
export function buildSaveFormQuery(
  state: SavePromptModeState,
  input: SaveFormQueryInput,
): SaveFormQuery {
  const { vaultId, ...rest } = input;
  if (state.mode === "update" && state.existing) {
    return { ...rest, kind: "update", itemId: state.existing.itemId };
  }
  return { ...rest, kind: "create", ...(vaultId ? { vaultId } : {}) };
}

/**
 * Broker guard: a save without `itemId` is rejected as a duplicate when the site already
 * has a saved login, unless the caller explicitly opted into creating another one.
 */
export function isDuplicateSaveBlocked(input: {
  itemId?: string;
  forceCreate?: boolean;
  existingCount: number;
}): boolean {
  if (input.itemId || input.forceCreate) {
    return false;
  }
  return input.existingCount > 0;
}
