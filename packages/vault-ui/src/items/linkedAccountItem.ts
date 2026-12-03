import type { ItemPlaintextV2 } from "@okkey/types";

/** Sentinel select value meaning no linked login account. */
export const NO_LINKED_ACCOUNT_VALUE = "";

export type LinkedAccountResolution =
  | { status: "none" }
  | { status: "ok"; item: ItemPlaintextV2 }
  | { status: "lost"; linkedAccountItemId: string };

type LinkedAccountFields = Pick<ItemPlaintextV2, "linkedAccountItemId" | "linkedAccountItemIds">;

/**
 * Resolve a login item's optional `linkedAccountItemId` against the unlocked vault.
 * Targets that are missing, soft-deleted, or not login items count as a broken link.
 */
export function resolveLinkedAccountItem(
  linkedAccountItemId: string | undefined,
  lookup: (itemId: string) => ItemPlaintextV2 | undefined,
): LinkedAccountResolution {
  const id = typeof linkedAccountItemId === "string" ? linkedAccountItemId.trim() : "";
  if (!id) {
    return { status: "none" };
  }
  const item = lookup(id);
  if (!item || item.deleted || item.categoryId !== "login") {
    return { status: "lost", linkedAccountItemId: id };
  }
  return { status: "ok", item };
}

/** Drop linked-account fields from plaintext (Clear broken-link / edit clear). */
export function clearLinkedAccountItemId(item: ItemPlaintextV2, nowMs = Date.now()): ItemPlaintextV2 {
  if (!item.linkedAccountItemId && !item.linkedAccountItemIds?.length) {
    return item;
  }
  const { linkedAccountItemId: _removed, linkedAccountItemIds: _removedIds, ...rest } = item;
  return {
    ...rest,
    updatedAtMs: nowMs,
  };
}

/** Normalize a picker value: empty / sentinel → undefined for storage. */
export function normalizeLinkedAccountItemId(value: string | undefined | null): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed === NO_LINKED_ACCOUNT_VALUE) {
    return undefined;
  }
  return trimmed;
}

/** Normalize a list of picker values: trim, drop blanks, dedupe (order preserved). */
export function normalizeLinkedAccountItemIds(
  values: readonly (string | undefined | null)[] | undefined | null,
): string[] {
  if (!values?.length) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const id = normalizeLinkedAccountItemId(value);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Read linked account ids from plaintext, preferring the multi-value field and falling back to
 * the singular id for older payloads.
 */
export function readLinkedAccountItemIds(item: LinkedAccountFields | undefined | null): string[] {
  if (!item) {
    return [];
  }
  const fromList = normalizeLinkedAccountItemIds(item.linkedAccountItemIds);
  if (fromList.length > 0) {
    return fromList;
  }
  const singular = normalizeLinkedAccountItemId(item.linkedAccountItemId);
  return singular ? [singular] : [];
}

/**
 * Encode linked account ids onto plaintext: singular first id for older clients, full list when
 * more than one (or always when any are set, so round-trips keep order).
 */
export function linkedAccountFieldsFromIds(ids: readonly string[] | undefined | null): LinkedAccountFields {
  const cleaned = normalizeLinkedAccountItemIds(ids);
  if (cleaned.length === 0) {
    return {};
  }
  return {
    linkedAccountItemId: cleaned[0],
    ...(cleaned.length > 1 ? { linkedAccountItemIds: cleaned } : {}),
  };
}

/** Replace linked-account fields on an item and bump `updatedAtMs`. */
export function applyLinkedAccountItemIds(
  item: ItemPlaintextV2,
  ids: readonly string[] | undefined | null,
  nowMs = Date.now(),
): ItemPlaintextV2 {
  const { linkedAccountItemId: _prev, linkedAccountItemIds: _prevIds, ...rest } = item;
  return {
    ...rest,
    ...linkedAccountFieldsFromIds(ids),
    updatedAtMs: nowMs,
  };
}
