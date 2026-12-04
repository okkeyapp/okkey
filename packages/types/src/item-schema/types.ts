import type { EntityId } from "../entity-id.js";

/** Wire schema version inside encrypted JSON (`schemaVersion`). */
export const ITEM_PLAINTEXT_SCHEMA_VERSION_V1 = 1 as const;
export const ITEM_PLAINTEXT_SCHEMA_VERSION_V2 = 2 as const;

export const ITEM_PLAINTEXT_SCHEMA_VERSION_LATEST = ITEM_PLAINTEXT_SCHEMA_VERSION_V2;

/** Stable category codes (extend by adding new ids + presets). */
export const ITEM_CATEGORY_LOGIN = "login" as const;

export type ItemFaviconSource = "manual" | "website";
export const ITEM_CATEGORY_SECURE_NOTE = "secure_note" as const;
export const ITEM_CATEGORY_CREDIT_CARD = "credit_card" as const;

export type ItemCategoryId =
  | typeof ITEM_CATEGORY_LOGIN
  | typeof ITEM_CATEGORY_SECURE_NOTE
  | typeof ITEM_CATEGORY_CREDIT_CARD
  | (string & {});

/**
 * Field types for Core v1 registry. Unknown future types are accepted on the wire
 * and normalized to {@link FieldValueUnknown}.
 */
export type FieldTypeId =
  | "text"
  | "password"
  | "totp"
  | "url"
  | "note"
  | "file"
  | "item"
  | (string & {});

export type FieldValueV2 =
  | FieldValueText
  | FieldValuePassword
  | FieldValueTotp
  | FieldValueUrl
  | FieldValueNote
  | FieldValueFile
  | FieldValueItem
  | FieldValueUnknown;

export interface FieldValueText {
  kind: "text";
  text: string;
}

export interface FieldValuePassword {
  kind: "password";
  password: string;
}

/** HMAC hash for RFC 6238 TOTP. Default when omitted: SHA1. */
export type TotpAlgorithm = "SHA1" | "SHA256" | "SHA512";

export interface FieldValueTotp {
  kind: "totp";
  /** Base32 secret; empty until user configures */
  secretBase32: string;
  periodSeconds?: number;
  digits?: number;
  /** HMAC algorithm; default SHA1 when omitted (legacy items). */
  algorithm?: TotpAlgorithm;
}

/** Autofill / copy-guard scope for a «Вебсайт URL» field. Default when omitted: entire-site. */
export type UrlAutofillScope = "entire-site" | "exact-url" | "none";

export interface FieldValueUrl {
  kind: "url";
  url: string;
  urlAutofillScope?: UrlAutofillScope;
}

export interface FieldValueNote {
  kind: "note";
  note: string;
  /**
   * Multiline click-to-copy. Omitted / true = disabled (default); false = enabled.
   */
  disableClickCopy?: boolean;
  /**
   * When false, multiline field uses a plain textarea (markdown source).
   * Omitted / true = rich-text editor enabled (default).
   */
  richTextEditor?: boolean;
}

export interface FieldValueFile {
  kind: "file";
  /** Opaque client-side ref when implemented (5.3+); empty in Core v1 */
  attachmentId?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  url?: string;
}

/** Reference to another vault item ("Запись" / linked account picker). */
export interface FieldValueItem {
  kind: "item";
  /** Selected item id; empty/omitted while the picker is unused. */
  itemId?: EntityId;
  /**
   * Category filter for the picker. Omit or empty = all categories.
   * Sign-in-with presets lock this to `["login"]`.
   */
  categoryIds?: string[];
}

/** Forward-compat bucket for unrecognized `type` / shape (older clients keep raw JSON). */
export interface FieldValueUnknown {
  kind: "unknown";
  declaredType: string;
  raw: unknown;
}

export interface ItemSectionV2 {
  id: string;
  title: string;
  order: number;
  /** Preset sections stay first by convention; UX may still reorder in 5.3. */
  isPreset?: boolean;
}

export interface ItemFieldV2 {
  id: string;
  type: FieldTypeId;
  sectionId: string;
  order: number;
  label?: string;
  value: FieldValueV2;
}

/**
 * Plaintext item v2 (client-only). Encrypted as UTF-8 JSON with VaultKey for sync.
 * @see ITEM_PLAINTEXT_SCHEMA_VERSION_V2
 */
export interface ItemPlaintextV2 {
  schemaVersion: typeof ITEM_PLAINTEXT_SCHEMA_VERSION_V2;
  itemId: EntityId;
  vaultId: EntityId;
  title: string;
  categoryId: ItemCategoryId;
  createdAtMs: number;
  updatedAtMs: number;
  deleted?: boolean;
  /** Epoch ms when the item was soft-deleted; used for retention and restore. */
  deletedAtMs?: number;
  /** When true, item is hidden from default lists for all vault members. */
  archived?: boolean;
  sections: ItemSectionV2[];
  fields: ItemFieldV2[];
  /** User-defined labels; omitted when empty. */
  tags?: string[];
  /** Encrypted attachment id for the item favicon; set after favicon upload on save. */
  faviconId?: EntityId;
  /** How the favicon was set; manual disables website auto-fetch for login items. */
  faviconSource?: ItemFaviconSource;
  /**
   * Optional link to another login item this account is signed in through ("Sign in with").
   * Client-only plaintext; omitted when unset. Older clients ignore unknown keys on decode
   * and drop the field on re-save until they learn it.
   * Prefer `linkedAccountItemIds` when multiple links are present; this stays as the first id
   * for older clients / extension autofill.
   */
  linkedAccountItemId?: EntityId;
  /**
   * Optional list of login items this account can sign in with. When set, takes precedence over
   * `linkedAccountItemId` on read. Clients that only understand the singular field still see the
   * first id via `linkedAccountItemId`.
   */
  linkedAccountItemIds?: EntityId[];
}
