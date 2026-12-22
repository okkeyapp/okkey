import type { WebMessageValues } from "@okkey/i18n";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../items/WorkspaceItemsContext", () => ({
  useWorkspaceItems: () => ({
    records: [
      {
        id: "note-alive",
        vaultId: "vault-1",
        folderId: null,
        categoryId: "secure_note",
        urls: [],
        title: "Alive note",
        description: "",
        tags: [],
        date: new Date("2026-01-01"),
        favorite: false,
        archived: false,
        deleted: false,
      },
      {
        id: "note-soft-deleted",
        vaultId: "vault-1",
        folderId: null,
        categoryId: "secure_note",
        urls: [],
        title: "Recently deleted note",
        description: "",
        tags: [],
        date: new Date("2026-01-01"),
        favorite: false,
        archived: false,
        deleted: true,
      },
    ],
  }),
}));

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({ accessToken: null }),
}));

vi.mock("../../items/useResolvedVaultEncryptionKey", () => ({
  useResolvedVaultEncryptionKey: () => null,
}));

vi.mock("../../items/useItemFaviconAttachmentUrl", () => ({
  useItemFaviconAttachmentUrl: () => ({ imageSrc: null, loading: false }),
}));

vi.mock("../../items/faviconMode", () => ({
  useClientWebsiteIconSrc: () => null,
}));

import ItemRecordField from "./ItemRecordField";

const PURGED_ITEM_ID = "1000000000000000038";

const t = (key: string, _values?: WebMessageValues) => {
  const map: Record<string, string> = {
    "web.items.detail.signInWith.linkLost": "Link lost",
    "web.items.detail.signInWith.openAria": "Open linked item",
    "web.keyForm.openItem": "Open",
    "web.keyForm.fieldLabels.item": "Item",
    "web.newItemPopup.signInWith.removeAria": "Remove",
  };
  return map[key] ?? key;
};

const baseField = {
  id: "linked-item",
  type: "item",
  label: "Item",
  value: "",
};

describe("ItemRecordField lost link", () => {
  it("shows Link lost with a neutral icon, not an id monogram", () => {
    render(
      <MemoryRouter>
        <ItemRecordField
          t={t}
          field={{ ...baseField, value: PURGED_ITEM_ID }}
          sectionId="section-1"
          sectionVariant="primary"
          mode="view"
          onItemIdChange={vi.fn()}
          onCategoryIdsChange={vi.fn()}
          onClear={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("Link lost")).toBeTruthy();
    expect(screen.getByTestId("lost-item-link-favicon")).toBeTruthy();
    // Previous bug: login favicon used the item id as `title` → monogram "10" / "38".
    expect(screen.queryByText("10")).toBeNull();
    expect(screen.queryByText("38")).toBeNull();
    expect(screen.queryByText(PURGED_ITEM_ID)).toBeNull();
    expect(screen.queryByRole("button", { name: /Open/i })).toBeNull();
  });

  it("still opens a soft-deleted (Recently deleted) linked item", () => {
    render(
      <MemoryRouter>
        <ItemRecordField
          t={t}
          field={{ ...baseField, value: "note-soft-deleted" }}
          sectionId="section-1"
          sectionVariant="primary"
          mode="view"
          onItemIdChange={vi.fn()}
          onCategoryIdsChange={vi.fn()}
          onClear={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("Recently deleted note")).toBeTruthy();
    expect(screen.queryByText("Link lost")).toBeNull();
    expect(screen.getByRole("button", { name: "Open linked item" })).toBeTruthy();
  });
});
