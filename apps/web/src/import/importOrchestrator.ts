import {
  createImporter,
  mapImportResultToOkkeyItems,
  type ImportResult,
  type OkkeyImportItemDraft,
} from "@okkey/import";
import { generateEntityId, ITEM_CATEGORY_LOGIN, type ItemFaviconSource, type ItemPlaintextV2 } from "@okkey/types";
import {
  parseKeyFieldFileValue,
  resolveKeyFieldFileMimeType,
  serializeKeyFieldFileValue,
  type KeyFieldFileValue,
} from "@okkey/ui";

import { deleteKeyFieldFileAttachment, uploadEncryptedAttachment } from "../api/key-field-files";
import { previewItemFavicon } from "../api/item-favicons";
import { VaultItemsAppendIncompleteError } from "../items/workspaceVaultItemsSync";
import {
  applyFaviconToItem,
  collectWebsiteUrlsFromItem,
  seedFaviconUrlCacheAfterUpload,
  syncItemFaviconForPlaintext,
  WEBSITE_FAVICON_LOOKUP_TIMEOUT_MS,
} from "../items/syncItemFavicon";

export type ImportOrchestratorProgress = {
  phase: "parsing" | "importing" | "done";
  processed: number;
  total: number;
  currentTitle?: string;
};

export type ImportOrchestratorResult = {
  createdCount: number;
  skippedCount: number;
  errors: string[];
};

export async function runVaultImport(params: {
  formatId: string;
  text: string;
  attachmentFiles?: Map<string, Uint8Array>;
  vaultId: string;
  targetFolderId: string | null;
  importFolders?: boolean;
  accessToken: string;
  vaultKey: Uint8Array;
  exportPassword?: string;
  createItem: (item: ItemPlaintextV2) => Promise<string>;
  /** Prefer when available — one drain and a few batch POSTs for the whole import. */
  createItems?: (items: ItemPlaintextV2[]) => Promise<string[]>;
  updateItem?: (item: ItemPlaintextV2) => Promise<string>;
  assignItemToFolder: (itemId: string, folderId: string | null) => Promise<void>;
  createFolder?: (label: string, parentFolderId?: string | null) => Promise<string>;
  setItemFavorite?: (itemId: string, favorite: boolean) => Promise<void>;
  onProgress?: (progress: ImportOrchestratorProgress) => void;
}): Promise<ImportOrchestratorResult> {
  params.onProgress?.({ phase: "parsing", processed: 0, total: 0 });

  const importer = createImporter(params.formatId, { password: params.exportPassword });
  const importResult: ImportResult = await importer.parse(params.text);
  if (!importResult.success) {
    return {
      createdCount: 0,
      skippedCount: 0,
      errors: [importResult.errorMessage ?? "Import parse failed"],
    };
  }

  const drafts = mapImportResultToOkkeyItems({
    result: importResult,
    vaultId: params.vaultId,
    attachmentFiles: params.attachmentFiles,
  });

  const errors = [...importResult.errors.map((error) => error.message)];
  let createdCount = 0;

  const folderIdByImportIndex = params.importFolders
    ? await createImportedFolderTree({
        importResult,
        targetFolderId: params.targetFolderId,
        createFolder: params.createFolder,
        errors,
      })
    : new Map<number, string>();

  const cipherFolderIndex = new Map<number, number>();
  for (const [cipherIndex, folderIndex] of importResult.folderRelationships) {
    cipherFolderIndex.set(cipherIndex, folderIndex);
  }

  type PreparedImport = {
    draftIndex: number;
    item: ItemPlaintextV2;
    uploadedFiles: KeyFieldFileValue[];
    attachmentWarnings: string[];
    favorite: boolean;
    faviconPng?: Uint8Array;
    faviconSource?: ItemFaviconSource;
  };

  const prepared: PreparedImport[] = [];

  for (let index = 0; index < drafts.length; index += 1) {
    const draft = drafts[index]!;
    params.onProgress?.({
      phase: "importing",
      processed: index,
      total: drafts.length,
      currentTitle: draft.item.title,
    });

    try {
      const next = await prepareImportDraftItem({
        draft,
        vaultId: params.vaultId,
        accessToken: params.accessToken,
        vaultKey: params.vaultKey,
      });
      for (const warning of next.attachmentWarnings) {
        errors.push(warning);
      }
      prepared.push({
        draftIndex: index,
        item: next.item,
        uploadedFiles: next.uploadedFiles,
        attachmentWarnings: next.attachmentWarnings,
        favorite: Boolean(draft.favorite),
        faviconPng: next.faviconPng,
        faviconSource: next.faviconSource,
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Import item failed");
    }
  }

  if (prepared.length === 0) {
    params.onProgress?.({
      phase: "done",
      processed: drafts.length,
      total: drafts.length,
    });
    return {
      createdCount: 0,
      skippedCount: drafts.length,
      errors,
    };
  }

  let committed = prepared;
  const itemsToCreate = prepared.map((entry) => entry.item);
  try {
    if (params.createItems && itemsToCreate.length > 1) {
      await params.createItems(itemsToCreate);
    } else {
      for (const entry of prepared) {
        await params.createItem(entry.item);
      }
    }
  } catch (error) {
    const createdIds =
      error instanceof VaultItemsAppendIncompleteError ? error.createdItemIds : [];
    const createdSet = new Set(createdIds);
    await Promise.allSettled(
      prepared
        .filter((entry) => !createdSet.has(entry.item.itemId))
        .flatMap((entry) =>
          entry.uploadedFiles.map((file) =>
            deleteKeyFieldFileAttachment({
              accessToken: params.accessToken,
              vaultId: params.vaultId,
              itemId: entry.item.itemId,
              file,
            }),
          ),
        ),
    );
    errors.push(error instanceof Error ? error.message : "Import batch create failed");
    committed = prepared.filter((entry) => createdSet.has(entry.item.itemId));
  }

  for (const entry of committed) {
    const itemId = entry.item.itemId;
    const importFolderIndex = cipherFolderIndex.get(entry.draftIndex);
    const mappedFolderId =
      importFolderIndex != null ? folderIdByImportIndex.get(importFolderIndex) : undefined;
    const assignTo =
      params.importFolders && mappedFolderId ? mappedFolderId : params.targetFolderId;

    try {
      if (assignTo) {
        await params.assignItemToFolder(itemId, assignTo);
      }
      if (entry.favorite && params.setItemFavorite) {
        await params.setItemFavorite(itemId, true);
      }
      createdCount += 1;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Import post-create failed");
      createdCount += 1;
    }
  }

  // Favicon attachments are only accepted for items that already exist on the server.
  await attachImportedFavicons({
    entries: committed,
    accessToken: params.accessToken,
    vaultKey: params.vaultKey,
    updateItem: params.updateItem,
  });

  params.onProgress?.({
    phase: "done",
    processed: drafts.length,
    total: drafts.length,
  });

  return {
    createdCount,
    skippedCount: Math.max(0, drafts.length - createdCount),
    errors,
  };
}

async function createImportedFolderTree(params: {
  importResult: ImportResult;
  targetFolderId: string | null;
  createFolder?: (label: string, parentFolderId?: string | null) => Promise<string>;
  errors: string[];
}): Promise<Map<number, string>> {
  const folderIdByImportIndex = new Map<number, string>();
  if (!params.createFolder || params.importResult.folders.length === 0) {
    return folderIdByImportIndex;
  }

  const pathToOkkeyId = new Map<string, string>();

  const normalized = params.importResult.folders.map((folder, index) => ({
    index,
    path: normalizeImportFolderPath(folder.name),
  }));

  // Parents before children by path depth, then lexicographically.
  normalized.sort((a, b) => {
    const depthDiff = a.path.split("/").filter(Boolean).length - b.path.split("/").filter(Boolean).length;
    if (depthDiff !== 0) {
      return depthDiff;
    }
    return a.path.localeCompare(b.path);
  });

  // Ensure every parent path segment exists even if missing from export list.
  const allPaths = new Set<string>();
  for (const entry of normalized) {
    if (!entry.path) {
      continue;
    }
    const parts = entry.path.split("/");
    for (let i = 1; i <= parts.length; i += 1) {
      allPaths.add(parts.slice(0, i).join("/"));
    }
  }

  const orderedPaths = [...allPaths].sort((a, b) => {
    const depthDiff = a.split("/").length - b.split("/").length;
    if (depthDiff !== 0) {
      return depthDiff;
    }
    return a.localeCompare(b);
  });

  for (const path of orderedPaths) {
    if (pathToOkkeyId.has(path)) {
      continue;
    }
    const parts = path.split("/");
    const segment = parts[parts.length - 1] ?? "";
    const parentPath = parts.slice(0, -1).join("/");
    const parentId = parentPath
      ? pathToOkkeyId.get(parentPath) ?? params.targetFolderId
      : params.targetFolderId;
    try {
      const createdId = await params.createFolder(segment, parentId);
      if (createdId) {
        pathToOkkeyId.set(path, createdId);
      }
    } catch (error) {
      params.errors.push(
        error instanceof Error ? error.message : `Failed to create folder "${path}"`,
      );
    }
  }

  for (const entry of normalized) {
    const id = entry.path ? pathToOkkeyId.get(entry.path) : undefined;
    if (id) {
      folderIdByImportIndex.set(entry.index, id);
    }
  }

  return folderIdByImportIndex;
}

function normalizeImportFolderPath(name: string): string {
  return name.replace(/\\/g, "/").replace(/^\/+/g, "").replace(/\/+$/g, "").trim();
}

/**
 * Upload regular attachments before ITEM_CREATE. Favicons are handled after the
 * records exist (see attachImportedFavicons).
 */
async function prepareImportDraftItem(params: {
  draft: OkkeyImportItemDraft;
  vaultId: string;
  accessToken: string;
  vaultKey: Uint8Array;
}): Promise<{
  item: ItemPlaintextV2;
  uploadedFiles: KeyFieldFileValue[];
  attachmentWarnings: string[];
  faviconPng?: Uint8Array;
  faviconSource?: ItemFaviconSource;
}> {
  let item: ItemPlaintextV2 = { ...params.draft.item, vaultId: params.vaultId };
  const attachmentWarnings: string[] = [];
  const uploadedFiles: KeyFieldFileValue[] = [];
  const faviconPng =
    params.draft.faviconPng && params.draft.faviconPng.byteLength > 0
      ? params.draft.faviconPng
      : undefined;
  const faviconSource = item.faviconSource;

  for (const attachment of params.draft.attachments) {
    try {
      const mimeType = resolveKeyFieldFileMimeType(attachment.fileName, attachment.mimeType);
      const uploaded = await uploadEncryptedAttachment({
        accessToken: params.accessToken,
        vaultId: params.vaultId,
        itemId: item.itemId,
        vaultKey: params.vaultKey,
        plaintext: attachment.bytes,
        name: attachment.fileName,
        mimeType,
        sizeBytes: attachment.bytes.byteLength,
      });
      uploadedFiles.push(uploaded);
      item = attachment.targetFieldId
        ? setFileField(item, attachment.targetFieldId, uploaded)
        : appendFileField(item, uploaded);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Upload failed";
      attachmentWarnings.push(
        `${item.title}: attachment "${attachment.fileName}" skipped (${reason})`,
      );
    }
  }

  item = applyFaviconToItem(item, undefined, undefined);

  return { item, uploadedFiles, attachmentWarnings, faviconPng, faviconSource };
}

const IMPORT_FAVICON_CONCURRENCY = 3;

type FaviconLookup = Uint8Array | null;

async function lookupWebsiteFaviconBytes(
  accessToken: string,
  urls: string[],
): Promise<FaviconLookup> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error("FAVICON_LOOKUP_TIMEOUT")),
      WEBSITE_FAVICON_LOOKUP_TIMEOUT_MS,
    );
  });
  try {
    // Throws when the provider mode is off/client, so those modes stay lookup-free.
    const blob = await Promise.race([previewItemFavicon(accessToken, urls), timeout]);
    if (!blob) {
      return null;
    }
    if (typeof blob.arrayBuffer === "function") {
      return new Uint8Array(await blob.arrayBuffer());
    }
    return new Uint8Array(await new Response(blob).arrayBuffer());
  } catch {
    return null;
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

function websiteLookupKey(urls: string[]): string {
  const hosts = urls.map((url) => {
    try {
      return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
    } catch {
      return url.toLowerCase();
    }
  });
  return [...new Set(hosts)].sort().join("|");
}

async function attachImportedFavicons(params: {
  entries: Array<{
    item: ItemPlaintextV2;
    faviconPng?: Uint8Array;
    faviconSource?: ItemFaviconSource;
  }>;
  accessToken: string;
  vaultKey: Uint8Array;
  updateItem?: (item: ItemPlaintextV2) => Promise<string>;
}): Promise<void> {
  const updateItem = params.updateItem;
  if (!updateItem || params.entries.length === 0) {
    return;
  }

  const lookups = new Map<string, Promise<FaviconLookup>>();
  const lookupOnce = (urls: string[]): Promise<FaviconLookup> => {
    const key = websiteLookupKey(urls);
    let pending = lookups.get(key);
    if (!pending) {
      pending = lookupWebsiteFaviconBytes(params.accessToken, urls);
      lookups.set(key, pending);
    }
    return pending;
  };

  const processEntry = async (entry: (typeof params.entries)[number]): Promise<void> => {
    try {
      const base = entry.item;
      let sync;
      if (entry.faviconPng) {
        sync = await syncItemFaviconForPlaintext(params.accessToken, params.vaultKey, base, undefined, {
          faviconSource: entry.faviconSource ?? "manual",
          manualFaviconPng: entry.faviconPng,
        });
      } else {
        if (base.categoryId !== ITEM_CATEGORY_LOGIN || entry.faviconSource === "manual") {
          return;
        }
        const urls = collectWebsiteUrlsFromItem(base);
        if (urls.length === 0) {
          return;
        }
        const bytes = await lookupOnce(urls);
        if (!bytes || bytes.byteLength === 0) {
          return;
        }
        // Each record uploads its own attachment from the shared bytes.
        sync = await syncItemFaviconForPlaintext(
          params.accessToken,
          params.vaultKey,
          base,
          undefined,
          { websiteFaviconPng: bytes },
        );
      }
      if (!sync.uploadedFavicon) {
        return;
      }
      try {
        await updateItem(sync.item);
      } catch (error) {
        await deleteKeyFieldFileAttachment({
          accessToken: params.accessToken,
          vaultId: base.vaultId,
          itemId: base.itemId,
          file: sync.uploadedFavicon,
        }).catch(() => undefined);
        throw error;
      }
      entry.item = sync.item;
      seedFaviconUrlCacheAfterUpload({
        vaultId: sync.item.vaultId,
        itemId: sync.item.itemId,
        uploadedFavicon: sync.uploadedFavicon,
        uploadedPngBytes: sync.uploadedPngBytes,
      });
    } catch {
      // Favicons are best-effort; import must not fail because of them.
    }
  };

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < params.entries.length) {
      const entry = params.entries[next]!;
      next += 1;
      await processEntry(entry);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(IMPORT_FAVICON_CONCURRENCY, params.entries.length) }, worker),
  );
}

const IMPORT_ATTACHMENTS_SECTION_ID = "attachments";

function fileValueFromUpload(file: KeyFieldFileValue) {
  const parsed = parseKeyFieldFileValue(serializeKeyFieldFileValue(file));
  if (!parsed) {
    return { kind: "file" as const, name: file.name };
  }
  return {
    kind: "file" as const,
    attachmentId: parsed.attachmentId,
    name: parsed.name,
    mimeType: parsed.mimeType,
    sizeBytes: parsed.sizeBytes,
  };
}

function setFileField(
  item: ItemPlaintextV2,
  fieldId: string,
  file: KeyFieldFileValue,
): ItemPlaintextV2 {
  let found = false;
  const fields = item.fields.map((field) => {
    if (field.id !== fieldId) {
      return field;
    }
    found = true;
    return {
      ...field,
      type: "file" as const,
      label: field.label ?? file.name ?? "Attachment",
      value: fileValueFromUpload(file),
    };
  });
  if (found) {
    return { ...item, fields };
  }
  return appendFileField(item, file);
}

function appendFileField(item: ItemPlaintextV2, file: KeyFieldFileValue): ItemPlaintextV2 {
  const existingSection = item.sections.find((section) => section.id === IMPORT_ATTACHMENTS_SECTION_ID);
  const sectionId = existingSection?.id ?? IMPORT_ATTACHMENTS_SECTION_ID;
  const sections = existingSection
    ? item.sections
    : [
        ...item.sections,
        {
          id: sectionId,
          title: "Attachments",
          order: item.sections.reduce((max, section) => Math.max(max, section.order), -1) + 1,
          isPreset: false,
        },
      ];

  const sectionFieldCount = item.fields.filter((field) => field.sectionId === sectionId).length;

  return {
    ...item,
    sections,
    fields: [
      ...item.fields,
      {
        id: generateEntityId(),
        type: "file",
        sectionId,
        order: sectionFieldCount,
        label: file.name ?? "Attachment",
        value: fileValueFromUpload(file),
      },
    ],
  };
}
