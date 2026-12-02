import type { ItemFieldV2, ItemPlaintextV2, ItemSectionV2 } from "@okkey/types";
import { ITEM_PLAINTEXT_SCHEMA_VERSION_V2 } from "@okkey/types";
import type { EntityId } from "@okkey/types";
import { normalizePinValue, parseKeyFieldFileValue, serializeKeyFieldSecretRaw } from "@okkey/ui";

import type { KeyFormEditorField, KeyFormEditorSection } from "../key-form/KeyFormEditor.js";
import {
  DEFAULT_TOTP_ALGORITHM,
  DEFAULT_TOTP_DIGITS,
  DEFAULT_TOTP_PERIOD_SECONDS,
  resolveTotpFieldFromFormInput,
} from "../key-form/totpFromSecret.js";
import { serializeSelectFieldValue } from "./keyFormSelectField.js";
import { linkedAccountFieldsFromIds } from "./linkedAccountItem.js";
import { SIGN_IN_WITH_SECTION_ID } from "../key-form/KeyFormEditor.js";

function isBlankWebsiteUrl(field: KeyFormEditorField): boolean {
  return field.type === "url" && (typeof field.value !== "string" || field.value.trim().length === 0);
}

/** Drop blank website URL rows (primary and extras). Website URL is optional for logins. */
export function omitBlankExtraWebsiteUrls(sections: readonly KeyFormEditorSection[]): KeyFormEditorSection[] {
  return sections.map((section) => {
    if (section.id !== "websites") {
      return section;
    }

    const fields = section.fields.filter((field) => !isBlankWebsiteUrl(field));
    return fields.length === section.fields.length ? section : { ...section, fields };
  });
}

function isBlankItemField(field: KeyFormEditorField): boolean {
  return field.type === "item" && (typeof field.value !== "string" || field.value.trim().length === 0);
}

function omitBlankItemFields(sections: readonly KeyFormEditorSection[]): KeyFormEditorSection[] {
  return sections
    .map((section) => ({
      ...section,
      fields: section.fields.filter((field) => !isBlankItemField(field)),
    }))
    .filter((section) => section.fields.length > 0);
}

function sectionsForItemPlaintext(sections: readonly KeyFormEditorSection[]): KeyFormEditorSection[] {
  return omitBlankItemFields(omitBlankExtraWebsiteUrls(sections))
    .map((section) => ({ ...section, fields: [...section.fields] }))
    .filter((section) => section.fields.length > 0);
}

function linkedAccountIdsFromSections(sections: readonly KeyFormEditorSection[]): string[] {
  const signInSection = sections.find((section) => section.id === SIGN_IN_WITH_SECTION_ID);
  if (!signInSection) {
    return [];
  }
  return signInSection.fields
    .filter((field) => field.type === "item")
    .map((field) => (typeof field.value === "string" ? field.value.trim() : ""))
    .filter((id) => id.length > 0);
}

const DEFAULT_SECTION_TITLES: Record<string, string> = {
  credentials: "General",
  websites: "Websites",
  [SIGN_IN_WITH_SECTION_ID]: "Sign in with",
  "api-access": "API Access",
  database: "Database",
  "wifi-router": "Wi‑Fi router",
  "credit-card": "Credit card",
  "admin-console": "Admin console",
  "bank-details": "Bank details",
  "personal-data": "Personal data",
  "personal-data-work": "Work",
  "loyalty-card": "Loyalty card",
  vehicle: "Vehicle",
  "vehicle-insurance": "Insurance",
  "travel-booking": "Travel booking",
  wallet: "Wallet",
};

function wireFieldType(field: KeyFormEditorField): string {
  if (field.type === "multiline-text") {
    return "note";
  }
  if (field.type === "recovery-codes") {
    return "recovery-codes";
  }
  return field.type;
}

function fieldValueFromForm(field: KeyFormEditorField): ItemFieldV2["value"] {
  const raw = typeof field.value === "string" ? field.value : "";

  switch (field.type) {
    case "password":
      return { kind: "password", password: raw };
    case "secret":
      return {
        kind: "unknown",
        declaredType: "secret",
        raw: serializeKeyFieldSecretRaw(field.secretKind ?? "password", raw),
      };
    case "url":
      return {
        kind: "url",
        url: raw,
        urlAutofillScope: field.urlAutofillScope ?? "entire-site",
      };
    case "totp": {
      const resolved = resolveTotpFieldFromFormInput({
        raw,
        storedPeriodSeconds: field.totpPeriodSeconds,
        storedDigits: field.totpDigits,
        storedAlgorithm: field.totpAlgorithm,
      });
      if (!resolved) {
        return {
          kind: "totp",
          secretBase32: "",
          periodSeconds: DEFAULT_TOTP_PERIOD_SECONDS,
          digits: DEFAULT_TOTP_DIGITS,
          algorithm: DEFAULT_TOTP_ALGORITHM,
        };
      }
      return {
        kind: "totp",
        secretBase32: resolved.secretBase32,
        periodSeconds: resolved.periodSeconds,
        digits: resolved.digits,
        algorithm: resolved.algorithm,
      };
    }
    case "multiline-text": {
      const noteValue: {
        kind: "note";
        note: string;
        disableClickCopy?: boolean;
        richTextEditor?: boolean;
      } = { kind: "note", note: raw };
      if (field.disableClickCopy === false) {
        noteValue.disableClickCopy = false;
      } else if (field.disableClickCopy === true) {
        noteValue.disableClickCopy = true;
      }
      if (field.richTextEditor === false) {
        noteValue.richTextEditor = false;
      }
      return noteValue;
    }
    case "file": {
      const parsed = parseKeyFieldFileValue(raw);
      if (parsed) {
        return {
          kind: "file",
          attachmentId: parsed.attachmentId,
          name: parsed.name,
          mimeType: parsed.mimeType,
          sizeBytes: parsed.sizeBytes,
        };
      }
      return { kind: "file", name: raw };
    }
    case "recovery-codes":
      return { kind: "unknown", declaredType: "recovery-codes", raw };
    case "address":
      return { kind: "unknown", declaredType: "address", raw };
    case "text":
    case "email":
    case "phone":
    case "date":
    case "card":
    case "card-expiry":
      return { kind: "text", text: raw };
    case "pin":
      return {
        kind: "unknown",
        declaredType: "secret",
        raw: serializeKeyFieldSecretRaw("password", normalizePinValue(raw)),
      };
    case "select":
      return serializeSelectFieldValue(field);
    case "item": {
      const itemId = raw.trim();
      const categoryIds = Array.isArray(field.itemCategoryIds)
        ? field.itemCategoryIds.map((id) => id.trim()).filter(Boolean)
        : [];
      return {
        kind: "item",
        ...(itemId ? { itemId } : {}),
        ...(categoryIds.length > 0 ? { categoryIds } : {}),
      };
    }
    default:
      return { kind: "unknown", declaredType: field.type, raw };
  }
}

export function keyFormSectionsToItemPlaintext(input: {
  sections: readonly KeyFormEditorSection[];
  itemId: EntityId;
  vaultId: EntityId;
  title: string;
  categoryId: string;
  nowMs?: number;
  tags?: readonly string[];
  /** Optional "Sign in with" target login item id (encrypted payload only). */
  linkedAccountItemId?: string;
  /** Optional multi "Sign in with" login item ids (encrypted payload only). */
  linkedAccountItemIds?: readonly string[];
}): ItemPlaintextV2 {
  const now = input.nowMs ?? Date.now();
  const sections: ItemSectionV2[] = [];
  const fields: ItemFieldV2[] = [];
  const sectionsToSave = sectionsForItemPlaintext(input.sections);
  const linkedFromSections = linkedAccountIdsFromSections(sectionsToSave);
  const linkedAccountFields = linkedAccountFieldsFromIds(
    linkedFromSections.length > 0
      ? linkedFromSections
      : (input.linkedAccountItemIds ??
          (typeof input.linkedAccountItemId === "string" ? [input.linkedAccountItemId] : undefined)),
  );

  sectionsToSave.forEach((section, sectionIndex) => {
    sections.push({
      id: section.id,
      title: section.title?.trim() || DEFAULT_SECTION_TITLES[section.id] || section.id,
      order: sectionIndex,
      isPreset: section.variant === "primary",
    });

    section.fields.forEach((field, fieldIndex) => {
      fields.push({
        id: field.id,
        type: wireFieldType(field),
        sectionId: section.id,
        order: fieldIndex,
        label: field.label,
        value: fieldValueFromForm(field),
      });
    });
  });

  return {
    schemaVersion: ITEM_PLAINTEXT_SCHEMA_VERSION_V2,
    itemId: input.itemId,
    vaultId: input.vaultId,
    title: input.title,
    categoryId: input.categoryId,
    createdAtMs: now,
    updatedAtMs: now,
    sections,
    fields,
    ...(input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
    ...linkedAccountFields,
  };
}
