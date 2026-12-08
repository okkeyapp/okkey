import type { ItemPlaintextV2 } from "@okkey/types";
import { readLinkedAccountItemIds } from "@okkey/vault-ui";

import type { NewItemFormPrefillValues } from "../components/items/NewItemForm";
import type { KeyFormEditorMessages } from "../components/key-form/keyFormI18n";
import { itemPlaintextToKeyFormSections } from "./itemPlaintextToKeyFormSections";

export function buildItemCopyPrefillValues(
  item: ItemPlaintextV2,
  folderId: string,
  messages: KeyFormEditorMessages,
  options?: { vaultId?: string },
): NewItemFormPrefillValues {
  const linkedAccountItemIds = readLinkedAccountItemIds(item);
  return {
    recordName: item.title,
    vaultId: options?.vaultId ?? item.vaultId,
    folderId,
    sections: structuredClone(itemPlaintextToKeyFormSections(item, messages, { includeEmptyFields: true })),
    tags: [...(item.tags ?? [])],
    ...(linkedAccountItemIds.length > 0 ? { linkedAccountItemIds } : {}),
    attachmentItemId: item.itemId,
    ...(item.faviconId ? { faviconId: item.faviconId } : {}),
    ...(item.faviconId ? { faviconItemId: item.itemId } : {}),
    ...(item.faviconSource ? { faviconSource: item.faviconSource } : {}),
  };
}
