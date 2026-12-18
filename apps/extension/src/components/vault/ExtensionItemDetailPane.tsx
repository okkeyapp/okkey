import { ITEM_CATEGORY_LOGIN, type ItemPlaintextV2, type Vault } from "@okkey/types";
import {
  ItemsDetailPanelEmptyStateFill,
  ItemDetailActionsBar,
  ScrollArea,
  type KeyFieldFileValue,
} from "@okkey/ui";
import {
  collectItemUrls,
  downloadKeyFieldFileAttachment,
  isLoginOrPasswordCopyField,
  loginItemMatchesTab,
  type ExtensionItemListRecord,
  type WorkspaceFolderNode,
} from "@okkey/vault";
import {
  CopyGuardConfirmPopup,
  DeleteItemsConfirmPopup,
  ItemActivitySection,
  ItemDetailSavePath,
  ItemRecordFavicon,
  KeyFormEditor,
  buildItemActivityEntries,
  enrichItemActivityWithItemTimestamps,
  mapItemActivityWireEntries,
  createKeyFormEditorMessages,
  createLocalizedKeyFieldTypes,
  filterKeyFieldTypesForFilesEnabled,
  itemPlaintextToKeyFormSections,
  useItemFaviconAttachmentUrl,
  type ItemActivityWireEntry,
  type KeyFormEditorMessages,
} from "@okkey/vault-ui";
import { useClientWebsiteIconSrc } from "../../lib/useFaviconProvider";
import { useCallback, useMemo, useRef, useState } from "react";
import type { WebLocale } from "@okkey/i18n";
import { toast } from "sonner";

import { AUTOFILL_MSG } from "../../lib/autofillMessages";
import { confirmUnfamiliarUrlCopy } from "../../lib/extensionCopyGuardConfirm";
import { copyTextWithExtensionClipboardPolicy } from "../../lib/extensionClipboard";
import { readActiveTabUrl } from "../../lib/deepLinks";
import {
  EXTENSION_POPUP_CONFIRM_WIDTH,
  EXTENSION_POPUP_DIALOG_LAYOUT,
} from "../../lib/extensionPopupDialog";
import { readExtensionDevicePrefs } from "../../lib/extensionVaultSession";
import { useRadixScrollAreaScrolled } from "../../lib/useRadixScrollAreaScrolled";
import { ExtensionItemFolderAssignControl } from "./ExtensionItemFolderAssignControl";
import { ExtensionItemRecordFieldView } from "./ExtensionItemRecordFieldView";

type ExtensionItemDetailPaneProps = {
  item: ItemPlaintextV2;
  vault?: Vault;
  folderId: string | null;
  folderLabel: string;
  folderNodes: readonly WorkspaceFolderNode[];
  actorLabel: string;
  activityWireEntries?: readonly ItemActivityWireEntry[];
  apiBaseUrl: string;
  accessToken: string;
  vaultKey: Uint8Array | null | undefined;
  /** Lookup vault keys for linked item favicons (may differ from the open item). */
  resolveVaultKey: (vaultId: string) => Uint8Array | null | undefined;
  /** All unlocked list records for resolving `item` field links. */
  itemRecords: readonly ExtensionItemListRecord[];
  locale: WebLocale;
  userId: string;
  favorite: boolean;
  canFavorite: boolean;
  canEdit?: boolean;
  canDelete: boolean;
  canArchive: boolean;
  canChangeFolder?: boolean;
  /** When set, mutating detail actions stay visible but disabled (offline). */
  actionsDisabledReason?: string | null;
  deletedItemsRetentionDays: number;
  onEdit: () => void;
  onCreateCapsule: () => void;
  onToggleFavorite: () => void;
  onToggleArchive: () => void;
  onToggleDelete: (deleted: boolean) => void | Promise<void>;
  onAssignFolder: (folderId: string | null) => Promise<void>;
  onCreateFolder: (label: string) => Promise<string>;
  onOpenInWeb: () => void;
  onOpenLinkedItem: (itemId: string) => void;
  t: (key: string, values?: Record<string, string | number | boolean>) => string;
};

/**
 * Extension detail pane — same composition as web ItemDetailCard.
 * Favorite / archive / soft-delete run locally (E3).
 */
export function ExtensionItemDetailPane(props: ExtensionItemDetailPaneProps) {
  const {
    item,
    vault,
    folderId,
    folderLabel,
    folderNodes,
    actorLabel,
    activityWireEntries = [],
    apiBaseUrl,
    accessToken,
    vaultKey,
    resolveVaultKey,
    itemRecords,
    locale,
    userId,
    favorite,
    canFavorite,
    canEdit = true,
    canDelete,
    canArchive,
    canChangeFolder = true,
    actionsDisabledReason = null,
    deletedItemsRetentionDays,
    onEdit,
    onCreateCapsule,
    onToggleFavorite,
    onToggleArchive,
    onToggleDelete,
    onAssignFolder,
    onCreateFolder,
    onOpenInWeb,
    onOpenLinkedItem,
    t,
  } = props;
  const mutationsLocked = Boolean(actionsDisabledReason);

  const detailScrollRef = useRef<HTMLDivElement>(null);
  const headerScrolled = useRadixScrollAreaScrolled(detailScrollRef);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copyGuardText, setCopyGuardText] = useState<string | null>(null);

  const archived = item.archived ?? false;
  const deleted = item.deleted ?? false;

  const keyFormMessages = useMemo(() => createKeyFormEditorMessages(locale), [locale]);
  const formSections = useMemo(
    () => itemPlaintextToKeyFormSections(item, keyFormMessages),
    [item, keyFormMessages],
  );
  const keyFormFieldTypes = useMemo(
    () => filterKeyFieldTypesForFilesEnabled(createLocalizedKeyFieldTypes(locale), true),
    [locale],
  );

  const faviconUrl = useItemFaviconAttachmentUrl({
    apiBaseUrl,
    accessToken,
    vaultKey,
    vaultId: item.vaultId,
    itemId: item.itemId,
    faviconId: item.faviconId,
    enabled: Boolean(vaultKey && item.faviconId),
  });
  const clientIconSrc = useClientWebsiteIconSrc(apiBaseUrl, collectItemUrls(item), !item.faviconId);

  const messagesWithCopy = useMemo((): KeyFormEditorMessages => {
    const isLoginItem = item.categoryId === ITEM_CATEGORY_LOGIN;
    return {
      ...keyFormMessages,
      copy: t("extension.vault.copy"),
      copied: t("extension.vault.copied"),
      ...(isLoginItem ? { openWebsite: t("extension.vault.openAndFill") } : null),
    };
  }, [item.categoryId, keyFormMessages, t]);

  const activityEntries = useMemo(() => {
    if (activityWireEntries.length > 0) {
      return enrichItemActivityWithItemTimestamps(
        mapItemActivityWireEntries(activityWireEntries, () => actorLabel),
        item,
        actorLabel,
      );
    }
    return buildItemActivityEntries({
      itemId: item.itemId,
      createdAtMs: item.createdAtMs,
      updatedAtMs: item.updatedAtMs,
      actorLabel,
    });
  }, [activityWireEntries, actorLabel, item]);

  const handleFileOpen = useCallback(
    async (file: KeyFieldFileValue) => {
      if (!vaultKey) {
        throw new Error("VAULT_KEY_REQUIRED");
      }
      return downloadKeyFieldFileAttachment({
        apiBaseUrl,
        accessToken,
        vaultId: item.vaultId,
        itemId: item.itemId,
        vaultKey,
        file,
      });
    },
    [accessToken, apiBaseUrl, item.itemId, item.vaultId, vaultKey],
  );

  const copyWithPolicy = useCallback(
    async (text: string) => {
      const prefs = await readExtensionDevicePrefs(userId);
      await copyTextWithExtensionClipboardPolicy({
        clipboardClearSeconds: prefs.clipboardClearSeconds,
        text,
      });
    },
    [userId],
  );

  const handleCopyAction = useCallback(
    async (text: string, field: { id: string; type: string }) => {
      const needsGuard =
        item.categoryId === ITEM_CATEGORY_LOGIN && isLoginOrPasswordCopyField(field);
      if (needsGuard) {
        const tabUrl = await readActiveTabUrl();
        if (!loginItemMatchesTab(item, tabUrl)) {
          setCopyGuardText(text);
          return;
        }
      }
      await copyWithPolicy(text);
    },
    [copyWithPolicy, item],
  );

  const firstWebsiteUrl = useMemo(() => {
    if (item.categoryId !== ITEM_CATEGORY_LOGIN) {
      return "";
    }
    return collectItemUrls(item)[0]?.trim() ?? "";
  }, [item]);

  const handleOpenWebsite = useCallback(async () => {
    const trimmed = firstWebsiteUrl.trim();
    if (!trimmed) {
      return;
    }
    if (item.categoryId === ITEM_CATEGORY_LOGIN) {
      await browser.runtime.sendMessage({
        type: AUTOFILL_MSG.openAndFill,
        itemId: item.itemId,
        url: trimmed,
      });
      return;
    }
    const withProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
    await browser.tabs.create({ url: withProtocol });
  }, [firstWebsiteUrl, item.categoryId, item.itemId]);

  const handleToggleDelete = useCallback(() => {
    if (mutationsLocked) {
      return;
    }
    // Restore is an edit; soft-delete stays allowed via canDelete after plan lapse.
    if (deleted) {
      if (!canEdit) {
        return;
      }
      void onToggleDelete(false);
      return;
    }
    if (!canDelete) {
      return;
    }
    setDeleteConfirmOpen(true);
  }, [canDelete, canEdit, deleted, mutationsLocked, onToggleDelete]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ItemDetailActionsBar
        t={t}
        favorite={favorite}
        archived={archived}
        deleted={deleted}
        headerScrolled={headerScrolled}
        showBack={false}
        onEdit={onEdit}
        onToggleFavorite={() => {
          if (mutationsLocked || !canFavorite) {
            return;
          }
          onToggleFavorite();
        }}
        onToggleArchive={() => {
          if (mutationsLocked || !canArchive || deleted) {
            return;
          }
          onToggleArchive();
        }}
        onToggleDelete={handleToggleDelete}
        onCreateCapsule={onCreateCapsule}
        canEdit={canEdit || mutationsLocked}
        canFavorite={!archived && !deleted && (canFavorite || mutationsLocked)}
        canArchive={!deleted && (canArchive || mutationsLocked)}
        canDelete={canDelete || mutationsLocked}
        canCreateCapsule={canEdit && !archived && !deleted}
        actionsDisabledReason={actionsDisabledReason}
        openInWebLabel={t("extension.vault.openInWeb")}
        onOpenInWeb={onOpenInWeb}
        openWebsiteLabel={firstWebsiteUrl ? t("extension.vault.open") : undefined}
        openWebsiteTooltip={firstWebsiteUrl ? t("extension.vault.openAndFill") : undefined}
        onOpenWebsite={firstWebsiteUrl ? () => void handleOpenWebsite() : undefined}
      />

      <ScrollArea ref={detailScrollRef} className="min-h-0 flex-1">
        <div className="mx-auto w-full max-w-[600px] flex-1 px-4 py-6">
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-4">
              <ItemRecordFavicon
                categoryId={item.categoryId}
                title={item.title}
                faviconId={item.faviconId}
                previewImageSrc={faviconUrl.imageSrc ?? clientIconSrc}
                previewLoading={faviconUrl.loading}
                size={40}
                alt=""
              />
              <h1 className="min-w-0 flex-1 text-xl font-semibold leading-7 text-foreground">
                {item.title || "—"}
              </h1>
            </div>

            <KeyFormEditor
              key={`${item.itemId}:${item.updatedAtMs}`}
              mode="view"
              initialSections={formSections}
              fieldTypes={keyFormFieldTypes}
              messages={messagesWithCopy}
              countryLocale={locale}
              onFileOpen={handleFileOpen}
              onCopyText={handleCopyAction}
              renderItemField={(props) => (
                <ExtensionItemRecordFieldView
                  {...props}
                  t={t}
                  records={itemRecords}
                  onOpenItem={onOpenLinkedItem}
                  apiBaseUrl={apiBaseUrl}
                  accessToken={accessToken}
                  resolveVaultKey={resolveVaultKey}
                  excludeItemId={item.itemId}
                />
              )}
            />

            <ItemDetailSavePath
              vault={vault}
              folderLabel={folderLabel}
              trailing={
                canChangeFolder && !deleted ? (
                  <ExtensionItemFolderAssignControl
                    t={t}
                    folderId={folderId}
                    folderNodes={folderNodes}
                    disabled={mutationsLocked}
                    onAssign={onAssignFolder}
                    onCreateFolder={onCreateFolder}
                  />
                ) : null
              }
            />

            <ItemActivitySection
              key={`activity-${item.itemId}`}
              t={t}
              locale={locale}
              entries={activityEntries}
            />
          </div>
        </div>
      </ScrollArea>

      <DeleteItemsConfirmPopup
        open={deleteConfirmOpen}
        multiple={false}
        retentionDays={deletedItemsRetentionDays}
        deleting={deleting}
        layout={EXTENSION_POPUP_DIALOG_LAYOUT}
        width={EXTENSION_POPUP_CONFIRM_WIDTH}
        t={t}
        onClose={() => setDeleteConfirmOpen(false)}
        onConfirm={() => {
          void (async () => {
            setDeleting(true);
            try {
              await onToggleDelete(true);
              setDeleteConfirmOpen(false);
            } finally {
              setDeleting(false);
            }
          })();
        }}
      />
      <CopyGuardConfirmPopup
        open={copyGuardText !== null}
        layout={EXTENSION_POPUP_DIALOG_LAYOUT}
        width={EXTENSION_POPUP_CONFIRM_WIDTH}
        t={t}
        onCancel={() => setCopyGuardText(null)}
        onCopy={() => {
          const text = copyGuardText;
          setCopyGuardText(null);
          if (!text) {
            return;
          }
          void confirmUnfamiliarUrlCopy({
            text,
            copy: copyWithPolicy,
            onSuccess: () => {
              toast.success(t("extension.vault.copied"));
            },
          });
        }}
      />
    </div>
  );
}

export function ExtensionItemDetailEmpty(props: {
  title: string;
  description: string;
}) {
  return (
    <div className="relative min-h-0 flex-1">
      <ItemsDetailPanelEmptyStateFill title={props.title} description={props.description} />
    </div>
  );
}
