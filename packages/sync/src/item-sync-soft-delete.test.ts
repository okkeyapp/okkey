import type { ItemPlaintextV2, SyncAppendEventRequestDto } from "@okkey/types";
import { describe, expect, it } from "vitest";

import { buildItemSyncMetadataFromPlaintext } from "./item-sync.js";

function item(partial: Partial<ItemPlaintextV2> = {}): ItemPlaintextV2 {
  return {
    schemaVersion: 2,
    itemId: "1000000000000000201",
    vaultId: "1000000000000000005",
    title: "Login",
    categoryId: "login",
    createdAtMs: 1,
    updatedAtMs: 2,
    sections: [],
    fields: [],
    ...partial,
  };
}

function updateRequest(): SyncAppendEventRequestDto {
  return {
    eventType: "ITEM_UPDATE",
    encryptedBlob: {
      v: 1,
      alg: "none",
      ciphertext: "AQID",
      crypto_version: 2,
    },
    baseVersion: 1,
  };
}

describe("buildItemSyncMetadataFromPlaintext soft-delete (web path)", () => {
  it("sets itemSoftDeleted=true for deleted plaintext on ITEM_UPDATE", () => {
    const request = buildItemSyncMetadataFromPlaintext(
      updateRequest(),
      item({ deleted: true, deletedAtMs: 1_700_000_000_000 }),
    );
    expect(request.eventType).toBe("ITEM_UPDATE");
    expect(request.itemSoftDeleted).toBe(true);
    expect(request.itemDeletedAtMs).toBe(1_700_000_000_000);
    expect(request.referencedItemId).toBe("1000000000000000201");
  });

  it("sets itemSoftDeleted=false for restore ITEM_UPDATE", () => {
    const request = buildItemSyncMetadataFromPlaintext(updateRequest(), item());
    expect(request.itemSoftDeleted).toBe(false);
    expect(request.itemDeletedAtMs).toBeUndefined();
  });
});
