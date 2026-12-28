import type { ItemPlaintextV2, Vault } from "@okkey/types";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  item: null as ItemPlaintextV2 | null,
  previewItemFavicon: vi.fn(),
  uploadEncryptedAttachment: vi.fn(),
  deleteKeyFieldFileAttachment: vi.fn(),
  updateItem: vi.fn(async (..._args: unknown[]) => undefined),
  assignItemToFolder: vi.fn(async (..._args: unknown[]) => undefined),
  resolveVaultEncryptionKey: vi.fn(async () => new Uint8Array(32)),
}));

vi.mock("../../items/faviconMode", () => ({
  useFaviconProviderMode: () => "direct",
  loadFaviconProviderMode: async () => "direct",
  resetFaviconProviderModeCache: () => undefined,
  useClientWebsiteIconSrc: () => undefined,
}));

vi.mock("../../api/item-favicons", () => ({
  previewItemFavicon: mocks.previewItemFavicon,
}));

vi.mock("../../api/key-field-files", () => ({
  uploadEncryptedAttachment: mocks.uploadEncryptedAttachment,
  deleteKeyFieldFileAttachment: mocks.deleteKeyFieldFileAttachment,
  downloadKeyFieldFileAttachment: vi.fn(),
  downloadKeyFieldFileAttachmentBytes: vi.fn(),
  uploadKeyFieldFileAttachment: vi.fn(),
}));

// The fake preview bytes are not a decodable image; pass them through unchanged.
vi.mock("../../lib/resizeFaviconImage", async () => {
  const actual = await vi.importActual<typeof import("../../lib/resizeFaviconImage")>(
    "../../lib/resizeFaviconImage",
  );
  return {
    ...actual,
    normalizeFaviconImageBytesToPng: async (bytes: Uint8Array) => bytes,
  };
});

vi.mock("../../auth/usePopupZoneGate", () => ({
  usePopupZoneGate: (_zone: string, open: boolean) => open,
}));

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({
    accessToken: "token",
    vaultKey: new Uint8Array(32),
    userId: "user-1",
  }),
  useAuthenticatedCoreClient: () => ({
    createWorkspaceItemTemplate: vi.fn(),
    updateWorkspaceItemTemplate: vi.fn(),
  }),
}));

vi.mock("../../items/WorkspaceItemsContext", () => ({
  useWorkspaceItems: () => ({
    fileUploadConstraints: { allowedExtensions: ["png"], maxSizeBytes: 1024 },
    filesInItemsEnabled: false,
    bootstrapped: false,
    resolveVaultEncryptionKey: mocks.resolveVaultEncryptionKey,
    getItemById: (itemId: string) => (mocks.item?.itemId === itemId ? mocks.item : undefined),
    updateItem: mocks.updateItem,
    getItemCreatedByUserId: () => "user-1",
  }),
}));

vi.mock("../../items/WorkspaceVaultProfilesContext", () => ({
  useWorkspaceVaultProfiles: () => ({
    canPutItem: () => true,
    canPostToVault: () => true,
  }),
}));

const FOLDER_ID = "1000000000000000555";
const folders = [{ id: FOLDER_ID, name: "Work", path: "Work", depth: 0, parentId: null }];
const itemFolderByItemId = new Map<string, string>();

vi.mock("../../folders/WorkspaceFoldersContext", () => ({
  useWorkspaceFolders: () => ({
    flatFolders: folders,
    createFolder: vi.fn(),
    assignItemToFolder: mocks.assignItemToFolder,
    itemFolderByItemId,
  }),
}));

vi.mock("../../items/useWorkspaceItemTemplates", () => ({
  useWorkspaceItemTemplates: () => ({ refresh: vi.fn() }),
}));

vi.mock("./useItemCategoryPreferences", () => ({
  useItemCategoryPreferences: () => ({
    favoriteTemplateIdSet: new Set<string>(),
    toggleTemplateFavorite: vi.fn(),
  }),
}));

import { createKeyFormEditorMessages } from "../key-form/keyFormI18n";
import { LocaleProvider } from "../../locale/LocaleContext";
import { keyFormSectionsToItemPlaintext } from "../../items/keyFormToItemPlaintext";
import EditItemPopup from "./EditItemPopup";
import { getDefaultSectionsForCategory } from "./itemCategoryDefaultSections";

const ITEM_ID = "1000000000000000001";
const VAULT_ID = "1000000000000000002";
const STORED_FAVICON_ID = "1000000000000000099";
const UPLOADED_FAVICON_ID = "1000000000000000123";

const vault: Vault = {
  id: VAULT_ID,
  workspaceId: "workspace-1",
  name: "Personal",
  description: "",
  icon: "vault",
  isPersonal: true,
  cryptoVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const labels: Record<string, string> = {
  "web.newItemPopup.save": "Save",
  "web.newItemPopup.cancel": "Cancel",
  "web.editItemPopup.title": "Edit item",
  "web.settingsPopup.close": "Close",
  "web.newItemPopup.recordNameLabel": "Item name",
  "web.newItemPopup.recordNamePlaceholder": "Name",
  "web.newItemPopup.noFolder": "No folder",
  "web.items.list.actions": "Actions",
  "web.newItemPopup.saveTemplate": "Save as template",
  "web.newItemPopup.uploadIcon": "Upload icon",
  "web.newItemPopup.uploadIconInvalid": "Invalid icon",
  "web.toast.save.loading": "Saving",
  "web.toast.save.success": "Saved",
  "web.toast.save.error": "Could not save",
  "web.toast.save.conflict": "Conflict",
  "web.editItemPopup.saveErrorGeneric": "Could not save",
  "web.editItemPopup.saveConflict": "Conflict",
};

const t = (key: string) => labels[key] ?? key;

function buildLoginItem(withIcon: boolean): ItemPlaintextV2 {
  const messages = createKeyFormEditorMessages("en");
  const sections = getDefaultSectionsForCategory("login", messages).map((section) => ({
    ...section,
    fields: section.fields.map((field) => {
      if (field.id === "login") {
        return { ...field, value: "ada" };
      }
      if (field.id === "password") {
        return { ...field, value: "secret-pass" };
      }
      if (field.id === "website-1") {
        return { ...field, value: "https://example.com" };
      }
      return field;
    }),
  }));
  const built = keyFormSectionsToItemPlaintext({
    sections,
    itemId: ITEM_ID,
    vaultId: VAULT_ID,
    title: "Example",
    categoryId: "login",
    nowMs: 1,
    tags: [],
  });
  return withIcon ? { ...built, faviconId: STORED_FAVICON_ID, faviconSource: "website" } : built;
}

function renderEditPopup() {
  return render(
    <MemoryRouter initialEntries={[`/?popup=editItem|${ITEM_ID}`]}>
      <LocaleProvider>
        <EditItemPopup
          t={t}
          workspaceId="workspace-1"
          workspaceName="Personal"
          vaults={[vault]}
          vaultsListReady
        />
      </LocaleProvider>
    </MemoryRouter>,
  );
}

async function settle() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
}

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size;
      },
    },
  });
}

beforeEach(() => {
  installMemoryLocalStorage();
  mocks.item = buildLoginItem(false);
  mocks.previewItemFavicon.mockReset();
  const previewBytes = Uint8Array.from([137, 80, 78, 71]);
  const previewBlob = new Blob([previewBytes], { type: "image/png" });
  // jsdom's Blob has no arrayBuffer(); the preview loader reads the bytes through it.
  if (typeof previewBlob.arrayBuffer !== "function") {
    Object.defineProperty(previewBlob, "arrayBuffer", {
      value: async () => previewBytes.buffer.slice(0),
    });
  }
  mocks.previewItemFavicon.mockResolvedValue(previewBlob);
  mocks.uploadEncryptedAttachment.mockReset();
  mocks.uploadEncryptedAttachment.mockResolvedValue({
    kind: "file",
    attachmentId: UPLOADED_FAVICON_ID,
    name: "favicon.png",
    mimeType: "image/png",
    sizeBytes: 4,
  });
  mocks.deleteKeyFieldFileAttachment.mockReset();
  mocks.updateItem.mockClear();
  mocks.assignItemToFolder.mockClear();
  mocks.resolveVaultEncryptionKey.mockClear();
  URL.createObjectURL = vi.fn(() => "blob:favicon-preview");
  URL.revokeObjectURL = vi.fn();
});

describe("EditItemPopup website favicon without a stored icon", () => {
  it("enables Save once the website favicon preview has loaded", async () => {
    renderEditPopup();
    await settle();

    expect(mocks.previewItemFavicon).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
  });

  it("uploads and stores the loaded favicon on Save without any other change", async () => {
    renderEditPopup();
    await settle();

    const save = screen.getByRole("button", { name: "Save" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);

    await waitFor(() => expect(mocks.updateItem).toHaveBeenCalled());
    expect(mocks.uploadEncryptedAttachment).toHaveBeenCalledTimes(1);
    const saved = mocks.updateItem.mock.calls[0]?.[0] as ItemPlaintextV2;
    expect(saved.faviconId).toBe(UPLOADED_FAVICON_ID);
    expect(saved.faviconSource).toBe("website");
    expect(mocks.assignItemToFolder).not.toHaveBeenCalled();
  });

  it("saves both the folder and the loaded favicon when the folder changes", async () => {
    renderEditPopup();
    await settle();

    const folderTrigger = screen
      .getAllByRole("combobox")
      .find((element) => element.textContent?.includes("No folder"));
    expect(folderTrigger).toBeDefined();
    fireEvent.click(folderTrigger!);
    fireEvent.click(await screen.findByRole("option", { name: /work/i }));

    const save = screen.getByRole("button", { name: "Save" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);

    await waitFor(() => expect(mocks.assignItemToFolder).toHaveBeenCalledWith(ITEM_ID, FOLDER_ID));
    expect(mocks.uploadEncryptedAttachment).toHaveBeenCalledTimes(1);
    const saved = mocks.updateItem.mock.calls[0]?.[0] as ItemPlaintextV2;
    expect(saved.faviconId).toBe(UPLOADED_FAVICON_ID);
  });
});

describe("EditItemPopup website favicon with a stored icon", () => {
  it("keeps Save disabled when opening edit without changes", async () => {
    mocks.item = buildLoginItem(true);
    renderEditPopup();
    await settle();

    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(mocks.uploadEncryptedAttachment).not.toHaveBeenCalled();
  });
});
