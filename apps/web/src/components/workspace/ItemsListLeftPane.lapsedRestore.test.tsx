import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import ItemsListLeftPane, { type ItemsListRecord } from "./ItemsListLeftPane";

const VAULT_ID = "vault-shared";
const CREATED_BY = "user-1";

const permits = {
  canPutItem: vi.fn(() => true),
  canDeleteItem: vi.fn(() => true),
  canUseFunction: vi.fn(() => true),
};

const itemsMock = {
  setItemArchived: vi.fn(),
  setItemsArchived: vi.fn(),
  setItemDeleted: vi.fn(),
  setItemsDeleted: vi.fn(() => Promise.resolve()),
  purgeItem: vi.fn(),
  purgeItems: vi.fn(),
  deletedItemsRetentionDays: 30,
  getItemCreatedByUserId: vi.fn(() => CREATED_BY),
};

vi.mock("../../locale/LocaleContext", () => ({
  useLocale: () => ({ locale: "en", t: (key: string) => key }),
}));

vi.mock("../../items/WorkspaceVaultProfilesContext", () => ({
  useWorkspaceVaultProfiles: () => ({
    canPutItem: permits.canPutItem,
    canDeleteItem: permits.canDeleteItem,
    canUseFunction: permits.canUseFunction,
  }),
}));

vi.mock("../../items/WorkspaceItemsContext", () => ({
  useWorkspaceItems: () => itemsMock,
}));

vi.mock("../../folders/WorkspaceFoldersContext", () => ({
  useWorkspaceFolders: () => ({
    setItemFavorite: vi.fn(),
    setItemsFavorite: vi.fn(),
  }),
}));

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({ accessToken: null, userId: CREATED_BY }),
}));

vi.mock("../../auth/SectionReauthContext", () => ({
  useSectionReauth: () => ({
    requestZoneUnlock: vi.fn(() => Promise.resolve(true)),
  }),
}));

vi.mock("../../items/useItemFaviconAttachmentUrl", () => ({
  useItemFaviconAttachmentUrl: () => ({ imageSrc: null, loading: false }),
}));

vi.mock("../../items/useResolvedVaultEncryptionKey", () => ({
  useResolvedVaultEncryptionKey: () => null,
}));

vi.mock("../../items/faviconMode", () => ({
  useClientWebsiteIconSrc: () => null,
}));

vi.mock("../../monitoring", () => ({
  useMonitoringIssueItemIds: () => undefined,
}));

vi.mock("../items/ItemRecordFavicon", () => ({
  LazyItemRecordFavicon: () => null,
}));

vi.mock("../items/DeleteItemsConfirmPopup", () => ({
  default: () => null,
}));

vi.mock("../items/PurgeItemsConfirmPopup", () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="purge-confirm-open" /> : null,
}));

vi.mock("@okkey/vault-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@okkey/vault-ui")>();
  return {
    ...actual,
    ItemsListFilterDropdown: () => null,
  };
});

function makeRecord(overrides: Partial<ItemsListRecord>): ItemsListRecord {
  return {
    id: "item-1",
    vaultId: VAULT_ID,
    folderId: null,
    categoryId: "login",
    urls: [],
    title: "Shared login",
    description: "",
    tags: [],
    date: new Date("2026-01-01T00:00:00Z"),
    favorite: false,
    archived: false,
    deleted: false,
    ...overrides,
  };
}

function renderPane(records: ItemsListRecord[], search = "") {
  return render(
    <MemoryRouter initialEntries={[`/items${search}`]}>
      <ItemsListLeftPane
        vaults={[{ id: VAULT_ID, name: "Shared", isPersonal: false }]}
        folderTree={[]}
        records={records}
      />
    </MemoryRouter>,
  );
}

async function openRowMenu(title: string) {
  const row = screen.getByText(title).closest("li");
  expect(row).not.toBeNull();
  const trigger = within(row as HTMLElement).getByRole("button", {
    name: "web.items.list.rowMenuAria",
  });
  // jsdom has no PointerEvent, so open the Radix menu through its keyboard path.
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  return await screen.findByRole("menu");
}

beforeAll(() => {
  // Radix primitives expect these browser APIs, which jsdom lacks.
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
  (globalThis as Record<string, unknown>).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => cleanup());

describe("ItemsListLeftPane row menu after license lapse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permits.canPutItem.mockImplementation(() => true);
    permits.canDeleteItem.mockImplementation(() => true);
    permits.canUseFunction.mockImplementation(() => true);
  });

  it("hides Restore for a deleted shared item after lapse but keeps Delete permanently", async () => {
    // After lapse: canEdit is false (soft-lock), canDelete stays true.
    permits.canPutItem.mockImplementation(() => false);
    permits.canDeleteItem.mockImplementation(() => true);

    renderPane(
      [makeRecord({ id: "item-deleted", title: "Deleted shared", deleted: true })],
      "?filter=deleted",
    );

    const menu = await openRowMenu("Deleted shared");

    expect(within(menu).queryByText("web.items.menu.restore")).not.toBeInTheDocument();
    const purge = within(menu).getByText("web.items.menu.deletePermanently");
    expect(purge).toBeInTheDocument();

    expect(screen.queryByTestId("purge-confirm-open")).not.toBeInTheDocument();
    fireEvent.click(purge);
    expect(await screen.findByTestId("purge-confirm-open")).toBeInTheDocument();
    expect(itemsMock.setItemDeleted).not.toHaveBeenCalled();
  });

  it("shows Restore for a deleted shared item without lapse and restores it on click", async () => {
    permits.canPutItem.mockImplementation(() => true);
    permits.canDeleteItem.mockImplementation(() => true);

    renderPane(
      [makeRecord({ id: "item-deleted", title: "Deleted shared", deleted: true })],
      "?filter=deleted",
    );

    const menu = await openRowMenu("Deleted shared");
    const restore = within(menu).getByText("web.items.menu.restore");
    expect(restore).toBeInTheDocument();

    fireEvent.click(restore);

    await waitFor(() => {
      expect(itemsMock.setItemDeleted).toHaveBeenCalledWith("item-deleted", false);
    });
  });

  it("keeps Delete for an active shared item after lapse", async () => {
    permits.canPutItem.mockImplementation(() => false);
    permits.canDeleteItem.mockImplementation(() => true);

    renderPane([makeRecord({ id: "item-active", title: "Active shared", deleted: false })]);

    const menu = await openRowMenu("Active shared");

    expect(within(menu).getByText("web.items.menu.delete")).toBeInTheDocument();
    expect(within(menu).queryByText("web.items.menu.restore")).not.toBeInTheDocument();
  });
});
