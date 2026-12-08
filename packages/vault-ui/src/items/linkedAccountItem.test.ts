import { describe, expect, it } from "vitest";
import type { ItemPlaintextV2 } from "@okkey/types";
import { ITEM_PLAINTEXT_SCHEMA_VERSION_V2 } from "@okkey/types";

import {
  NO_LINKED_ACCOUNT_VALUE,
  applyLinkedAccountItemIds,
  clearLinkedAccountItemId,
  linkedAccountFieldsFromIds,
  normalizeLinkedAccountItemId,
  normalizeLinkedAccountItemIds,
  readLinkedAccountItemIds,
  resolveLinkedAccountItem,
} from "./linkedAccountItem.js";

function loginItem(overrides: Partial<ItemPlaintextV2> = {}): ItemPlaintextV2 {
  return {
    schemaVersion: ITEM_PLAINTEXT_SCHEMA_VERSION_V2,
    itemId: "login-1",
    vaultId: "vault-1",
    title: "Google",
    categoryId: "login",
    createdAtMs: 1,
    updatedAtMs: 1,
    sections: [],
    fields: [],
    ...overrides,
  };
}

describe("resolveLinkedAccountItem", () => {
  it("returns none when the field is missing or blank", () => {
    expect(resolveLinkedAccountItem(undefined, () => undefined)).toEqual({ status: "none" });
    expect(resolveLinkedAccountItem("  ", () => undefined)).toEqual({ status: "none" });
  });

  it("returns ok for another present login item", () => {
    const target = loginItem({ itemId: "login-2", title: "SSO" });
    const result = resolveLinkedAccountItem("login-2", (id) => (id === "login-2" ? target : undefined));
    expect(result).toEqual({ status: "ok", item: target });
  });

  it("returns lost when the target is missing, deleted, or not a login", () => {
    expect(resolveLinkedAccountItem("gone", () => undefined)).toEqual({
      status: "lost",
      linkedAccountItemId: "gone",
    });
    expect(
      resolveLinkedAccountItem("login-2", () => loginItem({ itemId: "login-2", deleted: true })),
    ).toEqual({ status: "lost", linkedAccountItemId: "login-2" });
    expect(
      resolveLinkedAccountItem("note-1", () =>
        loginItem({ itemId: "note-1", categoryId: "secure_note", title: "Note" }),
      ),
    ).toEqual({ status: "lost", linkedAccountItemId: "note-1" });
  });
});

describe("clearLinkedAccountItemId", () => {
  it("removes the field and bumps updatedAtMs", () => {
    const item = loginItem({ linkedAccountItemId: "login-2", updatedAtMs: 10 });
    const cleared = clearLinkedAccountItemId(item, 99);
    expect(cleared.linkedAccountItemId).toBeUndefined();
    expect(cleared.updatedAtMs).toBe(99);
    expect(item.linkedAccountItemId).toBe("login-2");
  });

  it("is a no-op when the field is already absent", () => {
    const item = loginItem();
    expect(clearLinkedAccountItemId(item, 50)).toBe(item);
  });
});

describe("normalizeLinkedAccountItemId", () => {
  it("maps empty and sentinel values to undefined", () => {
    expect(normalizeLinkedAccountItemId(undefined)).toBeUndefined();
    expect(normalizeLinkedAccountItemId(null)).toBeUndefined();
    expect(normalizeLinkedAccountItemId("")).toBeUndefined();
    expect(normalizeLinkedAccountItemId(NO_LINKED_ACCOUNT_VALUE)).toBeUndefined();
    expect(normalizeLinkedAccountItemId("  ")).toBeUndefined();
  });

  it("trims a real item id", () => {
    expect(normalizeLinkedAccountItemId("  login-2  ")).toBe("login-2");
  });
});

describe("linked account id lists", () => {
  it("reads singular and multi fields with dedupe", () => {
    expect(readLinkedAccountItemIds({})).toEqual([]);
    expect(readLinkedAccountItemIds({ linkedAccountItemId: "login-2" })).toEqual(["login-2"]);
    expect(
      readLinkedAccountItemIds({
        linkedAccountItemId: "login-2",
        linkedAccountItemIds: ["login-3", "login-2", "  login-4  "],
      }),
    ).toEqual(["login-3", "login-2", "login-4"]);
  });

  it("encodes one id as singular only and many as both", () => {
    expect(linkedAccountFieldsFromIds(["login-2"])).toEqual({ linkedAccountItemId: "login-2" });
    expect(linkedAccountFieldsFromIds(["login-2", "login-3"])).toEqual({
      linkedAccountItemId: "login-2",
      linkedAccountItemIds: ["login-2", "login-3"],
    });
    expect(normalizeLinkedAccountItemIds(["", "a", "a", " b "])).toEqual(["a", "b"]);
  });

  it("applies and clears multi links on an item", () => {
    const item = loginItem({ linkedAccountItemId: "login-2", updatedAtMs: 10 });
    const withMany = applyLinkedAccountItemIds(item, ["login-3", "login-4"], 50);
    expect(withMany.linkedAccountItemId).toBe("login-3");
    expect(withMany.linkedAccountItemIds).toEqual(["login-3", "login-4"]);
    expect(withMany.updatedAtMs).toBe(50);
    const cleared = clearLinkedAccountItemId(withMany, 99);
    expect(cleared.linkedAccountItemId).toBeUndefined();
    expect(cleared.linkedAccountItemIds).toBeUndefined();
  });
});
