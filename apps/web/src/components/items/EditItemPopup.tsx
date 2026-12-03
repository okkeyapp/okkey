import type { WebMessageValues } from "@okkey/i18n";
import type { Vault } from "@okkey/types";
import { Button, Popup, type KeyFieldFileValue } from "@okkey/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { deleteKeyFieldFileAttachment } from "../../api/key-field-files";
import { useAuthVault, useAuthenticatedCoreClient } from "../../auth/AuthVaultContext";
import { usePopupZoneGate } from "../../auth/usePopupZoneGate";
import { useWorkspaceFolders } from "../../folders/WorkspaceFoldersContext";
import { NO_FOLDER_VALUE } from "../../folders/workspaceFolderTree";
import { deleteRemovedKeyFieldFiles } from "../../items/keyFieldFileAttachments";
import { itemPlaintextToKeyFormSections } from "../../items/itemPlaintextToKeyFormSections";
import { readLinkedAccountItemIds } from "@okkey/vault-ui";
import {
  buildTemplateCreatePayload,
  buildTemplateUpdatePayload,
  syncTemplateFaviconForSnapshot,
} from "../../items/itemTemplateHelpers";
import {
  applyFaviconToItem,
  keyFieldFileValueFromFaviconId,
  lookupWebsiteFaviconFromNetwork,
  seedFaviconUrlCacheAfterUpload,
  shouldAttachWebsiteFaviconInBackground,
  shouldSkipWebsiteFaviconSyncOnEdit,
  syncItemFaviconForPlaintext,
  type SyncItemFaviconResult,
} from "../../items/syncItemFavicon";
import { useWorkspaceItemTemplates } from "../../items/useWorkspaceItemTemplates";
import { useWorkspaceItems } from "../../items/WorkspaceItemsContext";
import { useWorkspaceVaultProfiles } from "../../items/WorkspaceVaultProfilesContext";
import { useLocale } from "../../locale/LocaleContext";
import { formatSaveError, runSaveWithToast } from "../../lib/saveWithToast";
import PopupSaveButton from "../ui/PopupSaveButton";
import { createKeyFormEditorMessages } from "../key-form/keyFormI18n";
import {
  EDIT_ITEM_POPUP_ID,
  POPUP_QUERY_PARAM,
  parsePopupQueryValue,
  popupQuerySearch,
} from "../../routes/popupQuery";
import { isItemCategoryId } from "./itemCategoryCatalog";
import NewItemForm, {
  buildItemFromEditSavePayload,
  type NewItemFormHandle,
  type NewItemFormInitialValues,
} from "./NewItemForm";
import NewItemFormActionsMenu from "./NewItemFormActionsMenu";
import ExitNewItemFormConfirmPopup from "./ExitNewItemFormConfirmPopup";
import SaveItemTemplatePopup from "./SaveItemTemplatePopup";
import { useItemCategoryPreferences } from "./useItemCategoryPreferences";

type EditItemPopupProps = {
  t: (messageKey: string, values?: WebMessageValues) => string;
  workspaceId: string;
  workspaceName: string;
  vaults: readonly Vault[];
  vaultsListReady: boolean;
};

export default function EditItemPopup({
  t,
  workspaceId,
  workspaceName,
  vaults,
  vaultsListReady,
}: EditItemPopupProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const activePopup = parsePopupQueryValue(searchParams.get(POPUP_QUERY_PARAM));
  const urlOpen = activePopup?.popupId === EDIT_ITEM_POPUP_ID;
  const itemId = urlOpen ? activePopup?.menuItemId?.trim() ?? "" : "";

  const formRef = useRef<NewItemFormHandle>(null);
  const [showValidation, setShowValidation] = useState(false);
  const [canSave, setCanSave] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [saveTemplateError, setSaveTemplateError] = useState<string | null>(null);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const { getItemById, updateItem, resolveVaultEncryptionKey, getItemCreatedByUserId } = useWorkspaceItems();
  const { canPutItem } = useWorkspaceVaultProfiles();
  const { assignItemToFolder, itemFolderByItemId } = useWorkspaceFolders();
  const { accessToken, vaultKey } = useAuthVault();
  const core = useAuthenticatedCoreClient();
  const { favoriteTemplateIdSet, toggleTemplateFavorite } = useItemCategoryPreferences();
  const { refresh: refreshTemplates } = useWorkspaceItemTemplates();
  const { locale } = useLocale();
  const keyFormMessages = useMemo(() => createKeyFormEditorMessages(locale), [locale]);

  function closePopup() {
    setShowValidation(false);
    setSaveError(null);
    setExitConfirmOpen(false);
    navigate(
      {
        pathname: location.pathname,
        search: popupQuerySearch(location.search, null),
        hash: location.hash,
      },
      { replace: false },
    );
  }

  const open = usePopupZoneGate("itemPopups", urlOpen, closePopup);

  const item = itemId ? getItemById(itemId) : undefined;
  const folderId = item ? itemFolderByItemId.get(item.itemId) ?? NO_FOLDER_VALUE : NO_FOLDER_VALUE;

  useEffect(() => {
    if (!open) {
      setExitConfirmOpen(false);
    }
  }, [open]);

  const initialValues = useMemo((): NewItemFormInitialValues | undefined => {
    if (!item || !isItemCategoryId(item.categoryId)) {
      return undefined;
    }
    const linkedAccountItemIds = readLinkedAccountItemIds(item);
    return {
      itemId: item.itemId,
      recordName: item.title,
      categoryId: item.categoryId,
      vaultId: item.vaultId,
      folderId,
      sections: itemPlaintextToKeyFormSections(item, keyFormMessages, { includeEmptyFields: true }),
      tags: item.tags ?? [],
      ...(linkedAccountItemIds.length > 0 ? { linkedAccountItemIds } : {}),
      createdAtMs: item.createdAtMs,
      attachmentItemId: item.itemId,
      ...(item.faviconId ? { faviconId: item.faviconId } : {}),
      ...(item.faviconId ? { faviconItemId: item.itemId } : {}),
      ...(item.faviconSource ? { faviconSource: item.faviconSource } : {}),
    };
  }, [item, folderId, keyFormMessages]);

  function handleCloseRequest(): boolean {
    if (formRef.current?.hasUnsavedChanges()) {
      setExitConfirmOpen(true);
      return false;
    }
    return true;
  }

  function requestClosePopup() {
    if (handleCloseRequest()) {
      closePopup();
    }
  }

  function confirmExit() {
    setExitConfirmOpen(false);
    closePopup();
  }

  async function handleSaveTemplate({ templateName, addToFavorite }: { templateName: string; addToFavorite: boolean }) {
    const snapshot = formRef.current?.getTemplateSnapshot();
    const faviconSyncInput = formRef.current?.getFaviconSyncInput();
    if (!snapshot || !core || !accessToken || !vaultKey || !isItemCategoryId(snapshot.categoryId)) {
      setSaveTemplateError(t("web.saveItemTemplatePopup.saveErrorGeneric"));
      return;
    }

    setSavingTemplate(true);
    setSaveTemplateError(null);
    try {
      const createdTemplate = await runSaveWithToast(
        {
          loading: t("web.toast.save.loading"),
          success: t("web.saveItemTemplatePopup.saveSuccess"),
          error: t("web.saveItemTemplatePopup.saveErrorGeneric"),
        },
        async () => {
          // Templates store structure only — skip field-file uploads.
          // Create first so item-favicon uploads can target the server-allocated id.
          const response = await core.createWorkspaceItemTemplate(
            workspaceId,
            buildTemplateCreatePayload(snapshot, templateName),
          );
          const createdTemplateId = response.template.id;
          let uploadedFavicon: KeyFieldFileValue | undefined;
          try {
            const favicon = await syncTemplateFaviconForSnapshot(
              accessToken,
              vaultKey,
              createdTemplateId,
              snapshot,
              faviconSyncInput,
            );
            uploadedFavicon = favicon.uploadedFavicon;
            if (favicon.faviconId || favicon.faviconSource) {
              await core.updateWorkspaceItemTemplate(
                workspaceId,
                createdTemplateId,
                buildTemplateUpdatePayload(
                  snapshot,
                  templateName,
                  favicon.faviconId ?? null,
                  favicon.faviconSource,
                ),
              );
            }
          } catch (error) {
            if (uploadedFavicon) {
              await deleteKeyFieldFileAttachment({
                accessToken,
                vaultId: snapshot.vaultId,
                itemId: createdTemplateId,
                file: uploadedFavicon,
              }).catch(() => undefined);
            }
            throw error;
          }
          await refreshTemplates();
          return response.template;
        },
      );
      if (addToFavorite && !favoriteTemplateIdSet.has(createdTemplate.id)) {
        toggleTemplateFavorite(createdTemplate.id);
      }
      setSaveTemplateOpen(false);
    } catch (error) {
      setSaveTemplateError(error instanceof Error ? error.message : t("web.saveItemTemplatePopup.saveErrorGeneric"));
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleSave() {
    const form = formRef.current;
    const validation = form?.validate();
    if (!validation?.ok) {
      setShowValidation(true);
      return;
    }
    const payload = form?.getSavePayload();
    if (!form || !payload || !item || !initialValues || payload.createdAtMs === undefined) {
      setShowValidation(true);
      return;
    }
    const faviconSyncInput = form.getFaviconSyncInput();
    const folderChanged = payload.folderId !== folderId;
    const itemContentChanged = form.hasItemContentChanges();

    if (!folderChanged && !itemContentChanged) {
      closePopup();
      setShowValidation(false);
      return;
    }

    if (itemContentChanged && !canPutItem(payload.vaultId, getItemCreatedByUserId(item.itemId))) {
      setSaveError(t("web.editItemPopup.saveErrorGeneric"));
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      await runSaveWithToast(
        {
          loading: t("web.toast.save.loading"),
          success: t("web.toast.save.success"),
          error: t("web.toast.save.error"),
          conflict: t("web.toast.save.conflict"),
        },
        async () => {
          if (itemContentChanged) {
            if (!accessToken || !vaultKey) {
              throw new Error("AUTH_REQUIRED");
            }
            const itemVaultKey = await resolveVaultEncryptionKey(payload.vaultId);
            const { payload: uploadedPayload, uploadedFiles } = await formRef.current!.uploadPendingFiles(payload);
            let updatedItem = buildItemFromEditSavePayload(uploadedPayload, uploadedPayload.createdAtMs!, item);
            let uploadedFavicon: KeyFieldFileValue | undefined;
            let faviconSync: SyncItemFaviconResult | undefined;
            try {
              // Unchanged website URLs: keep faviconId. Do not preview, upload, or delete.
              if (!shouldSkipWebsiteFaviconSyncOnEdit(item, updatedItem, faviconSyncInput)) {
                faviconSync = await syncItemFaviconForPlaintext(
                  accessToken,
                  itemVaultKey,
                  updatedItem,
                  item,
                  faviconSyncInput,
                );
                updatedItem = faviconSync.item;
                uploadedFavicon = faviconSync.uploadedFavicon;
                seedFaviconUrlCacheAfterUpload({
                  vaultId: uploadedPayload.vaultId,
                  itemId: uploadedPayload.itemId,
                  uploadedFavicon: faviconSync.uploadedFavicon,
                  uploadedPngBytes: faviconSync.uploadedPngBytes,
                });
              }
              await updateItem(updatedItem);
              // Only drop the previous attachment after a successful replacement upload in this save.
              // Clearing without a new upload is reserved for a positive background "absent" result.
              if (
                uploadedFavicon &&
                item.faviconId &&
                item.faviconId !== updatedItem.faviconId
              ) {
                await deleteKeyFieldFileAttachment({
                  accessToken,
                  vaultId: item.vaultId,
                  itemId: item.itemId,
                  file: keyFieldFileValueFromFaviconId(item.faviconId),
                }).catch(() => undefined);
              }
              if (
                shouldAttachWebsiteFaviconInBackground(updatedItem, faviconSyncInput, faviconSync)
              ) {
                const keptFaviconId = updatedItem.faviconId;
                const clearIfAbsent = Boolean(faviconSync?.clearFaviconIfBackgroundAbsent);
                void lookupWebsiteFaviconFromNetwork(accessToken, itemVaultKey, updatedItem)
                  .then(async (lookup) => {
                    if (lookup.status === "found") {
                      seedFaviconUrlCacheAfterUpload({
                        vaultId: uploadedPayload.vaultId,
                        itemId: uploadedPayload.itemId,
                        uploadedFavicon: lookup.sync.uploadedFavicon,
                        uploadedPngBytes: lookup.sync.uploadedPngBytes,
                      });
                      await updateItem(lookup.sync.item);
                      if (keptFaviconId && keptFaviconId !== lookup.sync.item.faviconId) {
                        await deleteKeyFieldFileAttachment({
                          accessToken,
                          vaultId: item.vaultId,
                          itemId: item.itemId,
                          file: keyFieldFileValueFromFaviconId(keptFaviconId),
                        }).catch(() => undefined);
                      }
                      return;
                    }
                    if (lookup.status === "absent" && clearIfAbsent && keptFaviconId) {
                      // URL changed and the new site positively has no icon — clear the kept previous.
                      await updateItem(applyFaviconToItem(updatedItem, undefined, undefined));
                      await deleteKeyFieldFileAttachment({
                        accessToken,
                        vaultId: item.vaultId,
                        itemId: item.itemId,
                        file: keyFieldFileValueFromFaviconId(keptFaviconId),
                      }).catch(() => undefined);
                    }
                    // "unavailable" (network/timeout/5xx): keep the previous favicon as-is.
                  })
                  .catch(() => undefined);
              }
            } catch (error) {
              const filesToDelete = uploadedFavicon ? [...uploadedFiles, uploadedFavicon] : uploadedFiles;
              await Promise.allSettled(
                filesToDelete.map((file) =>
                  deleteKeyFieldFileAttachment({ accessToken, vaultId: uploadedPayload.vaultId, itemId: uploadedPayload.itemId, file }),
                ),
              );
              throw error;
            }
            await deleteRemovedKeyFieldFiles(
              formRef.current?.getFileBaselineSections() ?? initialValues.sections,
              uploadedPayload.sections,
              (file) => deleteKeyFieldFileAttachment({ accessToken, vaultId: uploadedPayload.vaultId, itemId: uploadedPayload.itemId, file }),
            );
          }
          if (folderChanged) {
            await assignItemToFolder(
              payload.itemId,
              payload.folderId === NO_FOLDER_VALUE ? null : payload.folderId,
            );
          }
        },
      );
      closePopup();
      setShowValidation(false);
    } catch (error) {
      setSaveError(
        formatSaveError(error, t("web.toast.save.error"), t("web.editItemPopup.saveConflict")),
      );
    } finally {
      setSaving(false);
    }
  }

  if (!open || !item || !initialValues) {
    return null;
  }

  return (
    <>
      <Popup
        id={EDIT_ITEM_POPUP_ID}
        header={t("web.editItemPopup.title")}
        closeLabel={t("web.settingsPopup.close")}
        onClose={closePopup}
        onCloseRequest={handleCloseRequest}
        closeDisabled={saving || savingTemplate}
        panelClassName="min-h-[min(720px,calc(100dvh-32px))]"
        footer={
          <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 max-sm:flex-col max-sm:items-stretch">
            <NewItemFormActionsMenu
              t={t}
              disabled={saving || savingTemplate}
              onSaveTemplate={() => {
                setSaveTemplateError(null);
                setSaveTemplateOpen(true);
              }}
            />
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 max-sm:w-full max-sm:flex-col max-sm:items-stretch">
              <Button
                type="button"
                variant="outline"
                className="max-sm:w-full"
                onClick={requestClosePopup}
                disabled={saving || savingTemplate}
              >
                {t("web.newItemPopup.cancel")}
              </Button>
              <PopupSaveButton
                className="max-sm:w-full"
                saving={saving}
                disabled={!canSave}
                saveLabel={t("web.newItemPopup.save")}
                onClick={() => void handleSave()}
              />
            </div>
          </div>
        }
      >
        {saveError ? <p className="mb-4 text-sm text-destructive">{saveError}</p> : null}
        <NewItemForm
          ref={formRef}
          t={t}
          categoryId={initialValues.categoryId}
          workspaceName={workspaceName}
          vaults={vaults}
          vaultsListReady={vaultsListReady}
          showValidation={showValidation}
          initialValues={initialValues}
          onCanSaveChange={setCanSave}
        />
      </Popup>
      <ExitNewItemFormConfirmPopup
        open={exitConfirmOpen}
        t={t}
        onClose={() => setExitConfirmOpen(false)}
        onConfirm={confirmExit}
      />
      <SaveItemTemplatePopup
        open={saveTemplateOpen}
        t={t}
        saving={savingTemplate}
        error={saveTemplateError}
        initialTemplateName={formRef.current?.getTemplateSnapshot()?.recordName ?? ""}
        onClose={() => setSaveTemplateOpen(false)}
        onSave={(input) => void handleSaveTemplate(input)}
      />
    </>
  );
}
