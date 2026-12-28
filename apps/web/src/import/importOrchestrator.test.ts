import { ITEM_CATEGORY_LOGIN, type ItemPlaintextV2 } from "@okkey/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let drafts: unknown[] = [];

vi.mock("@okkey/import", () => ({
  createImporter: () => ({
    parse: async () => ({
      success: true,
      errors: [],
      folders: [],
      folderRelationships: new Map(),
    }),
  }),
  mapImportResultToOkkeyItems: () => drafts,
}));

const uploadEncryptedAttachment = vi.fn();
vi.mock("../api/key-field-files", () => ({
  uploadEncryptedAttachment: (input: { purpose?: string; itemId: string }) =>
    uploadEncryptedAttachment(input),
  deleteKeyFieldFileAttachment: vi.fn(async () => undefined),
  downloadKeyFieldFileAttachmentBytes: vi.fn(),
}));

const previewItemFavicon = vi.fn();
vi.mock("../api/item-favicons", () => ({
  previewItemFavicon: (...args: unknown[]) => previewItemFavicon(...args),
}));

vi.mock("../lib/resizeFaviconImage", () => ({
  normalizeFaviconImageBytesToPng: async (bytes: Uint8Array) => bytes,
}));

vi.mock("../items/useItemFaviconAttachmentUrl", () => ({
  seedItemFaviconAttachmentUrl: vi.fn(),
}));

vi.mock("../items/useItemFormFaviconPreview", () => ({
  websiteUrlsLookupKey: (urls: readonly string[]) => urls.join("|"),
}));

vi.mock("../items/workspaceVaultItemsSync", () => ({
  VaultItemsAppendIncompleteError: class extends Error {
    createdItemIds: string[] = [];
  },
}));

import { runVaultImport } from "./importOrchestrator";

function loginItem(itemId: string, url: string, extra?: Partial<ItemPlaintextV2>): ItemPlaintextV2 {
  return {
    itemId,
    vaultId: "vault-1",
    categoryId: ITEM_CATEGORY_LOGIN,
    title: itemId,
    sections: [],
    fields: [
      {
        id: `${itemId}-url`,
        type: "url",
        sectionId: "main",
        order: 0,
        value: { kind: "url", url },
      },
    ],
    ...extra,
  } as unknown as ItemPlaintextV2;
}

function draft(item: ItemPlaintextV2, faviconPng?: Uint8Array) {
  return { item, attachments: [], faviconPng };
}

async function run(
  overrides: Partial<Parameters<typeof runVaultImport>[0]> = {},
) {
  const createdIds: string[] = [];
  const createItem = vi.fn(async (item: ItemPlaintextV2) => {
    calls.push(`create:${item.itemId}`);
    createdIds.push(item.itemId);
    return item.itemId;
  });
  const updateItem = vi.fn(async (item: ItemPlaintextV2) => {
    calls.push(`update:${item.itemId}`);
    return item.itemId;
  });
  const result = await runVaultImport({
    formatId: "test",
    text: "",
    vaultId: "vault-1",
    targetFolderId: null,
    accessToken: "token",
    vaultKey: new Uint8Array(32),
    createItem,
    updateItem,
    assignItemToFolder: async () => undefined,
    ...overrides,
  });
  return { result, createItem, updateItem };
}

beforeEach(() => {
  calls.length = 0;
  drafts = [];
  uploadEncryptedAttachment.mockReset();
  previewItemFavicon.mockReset();
  uploadEncryptedAttachment.mockImplementation(async (input: { purpose?: string; itemId: string }) => {
    calls.push(`upload:${input.purpose ?? "file"}:${input.itemId}`);
    return { attachmentId: `att-${input.itemId}`, name: "favicon.png" };
  });
  previewItemFavicon.mockImplementation(async () => new Blob([new Uint8Array([1, 2, 3])]));
});

describe("runVaultImport favicons", () => {
  it("creates records first, then uploads the website favicon and persists it", async () => {
    drafts = [draft(loginItem("a", "https://example.com"))];
    const { result, updateItem } = await run();

    expect(result.createdCount).toBe(1);
    expect(calls).toEqual(["create:a", "upload:item-favicon:a", "update:a"]);
    expect(updateItem.mock.calls[0]![0]).toMatchObject({
      itemId: "a",
      faviconId: "att-a",
      faviconSource: "website",
    });
  });

  it("restores a native export icon after create and keeps the manual source", async () => {
    drafts = [
      draft(loginItem("a", "https://example.com", { faviconSource: "manual" }), new Uint8Array([9, 9])),
    ];
    const { updateItem } = await run();

    expect(previewItemFavicon).not.toHaveBeenCalled();
    expect(calls).toEqual(["create:a", "upload:item-favicon:a", "update:a"]);
    expect(updateItem.mock.calls[0]![0]).toMatchObject({
      faviconId: "att-a",
      faviconSource: "manual",
    });
  });

  it("looks up a shared domain once and updates every record", async () => {
    drafts = [
      draft(loginItem("a", "https://example.com/a")),
      draft(loginItem("b", "https://example.com/b")),
      draft(loginItem("c", "https://EXAMPLE.com/c")),
    ];
    const { updateItem } = await run();

    expect(previewItemFavicon).toHaveBeenCalledTimes(1);
    expect(updateItem).toHaveBeenCalledTimes(3);
    expect(uploadEncryptedAttachment.mock.calls.map(([input]) => input.itemId).sort()).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("does not fail the import when the favicon upload fails", async () => {
    drafts = [draft(loginItem("a", "https://example.com"))];
    uploadEncryptedAttachment.mockRejectedValue(new Error("boom"));
    const { result, updateItem } = await run();

    expect(result.createdCount).toBe(1);
    expect(updateItem).not.toHaveBeenCalled();
  });

  it("does not crash when updateItem is not provided", async () => {
    drafts = [draft(loginItem("a", "https://example.com"))];
    const { result } = await run({ updateItem: undefined });

    expect(result.createdCount).toBe(1);
  });
});
