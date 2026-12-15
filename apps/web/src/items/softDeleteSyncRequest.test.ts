/**
 * The web soft-delete path uses updateItem → ITEM_UPDATE with itemSoftDeleted=true
 * (buildItemUpdateAppendRequest + buildItemSyncMetadataFromPlaintext), not ITEM_DELETE.
 * After a paid-plan lapse the API must accept that shape for Recently deleted.
 */
import { buildItemSyncMetadataFromPlaintext } from "@okkey/sync/item-sync";
import type { ItemPlaintextV2, SyncAppendEventRequestDto } from "@okkey/types";
import { describe, expect, it } from "vitest";

import { withItemDeletedState } from "./itemDelete";

function baseItem(): ItemPlaintextV2 {
  return {
    schemaVersion: 2,
    itemId: "1000000000000000201",
    vaultId: "1000000000000000005",
    title: "Shared login",
    categoryId: "login",
    createdAtMs: 1,
    updatedAtMs: 2,
    sections: [],
    fields: [],
  };
}

function stubUpdateRequest(): SyncAppendEventRequestDto {
  return {
    eventType: "ITEM_UPDATE",
    encryptedBlob: {
      v: 1,
      alg: "none",
      ciphertext: "AQID",
      crypto_version: 2,
    },
    baseVersion: 3,
  };
}

describe("web soft-delete sync request shape", () => {
  it("marks ITEM_UPDATE with itemSoftDeleted=true when moving to Recently deleted", () => {
    const deleted = withItemDeletedState(baseItem(), true);
    const request = buildItemSyncMetadataFromPlaintext(stubUpdateRequest(), deleted);

    expect(request.eventType).toBe("ITEM_UPDATE");
    expect(request.referencedItemId).toBe(deleted.itemId);
    expect(request.itemSoftDeleted).toBe(true);
    expect(typeof request.itemDeletedAtMs).toBe("number");
    expect(request.itemDeletedAtMs).toBeGreaterThan(0);
  });

  it("marks restore ITEM_UPDATE with itemSoftDeleted=false", () => {
    const restored = withItemDeletedState(
      { ...baseItem(), deleted: true, deletedAtMs: 10 },
      false,
    );
    const request = buildItemSyncMetadataFromPlaintext(stubUpdateRequest(), restored);

    expect(request.eventType).toBe("ITEM_UPDATE");
    expect(request.itemSoftDeleted).toBe(false);
    expect(request.itemDeletedAtMs).toBeUndefined();
  });
});
