import type { WebMessageValues } from "@okkey/i18n";
import {
  applyLinkedAccountItemIds,
  readLinkedAccountItemIds,
  resolveLinkedAccountItem,
} from "@okkey/vault-ui";
import { Button, cn, mutedSurfaceHoverBgClassName } from "@okkey/ui";
import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { useClientWebsiteIconSrc } from "../../items/faviconMode";
import { useItemFaviconAttachmentUrl } from "../../items/useItemFaviconAttachmentUrl";
import { useResolvedVaultEncryptionKey } from "../../items/useResolvedVaultEncryptionKey";
import { useWorkspaceItems } from "../../items/WorkspaceItemsContext";
import { useAuthVault } from "../../auth/AuthVaultContext";
import { ITEM_QUERY_PARAM } from "../../routes/paths";
import ItemRecordFavicon from "./ItemRecordFavicon";

type ItemSignInWithDetailProps = {
  t: (messageKey: string, values?: WebMessageValues) => string;
  itemId: string;
  linkedAccountItemId: string | undefined;
  linkedAccountItemIds?: readonly string[];
  canEdit: boolean;
};

function LinkedAccountChip({
  t,
  linkedAccountItemId,
}: {
  t: (messageKey: string, values?: WebMessageValues) => string;
  linkedAccountItemId: string;
}) {
  const { accessToken } = useAuthVault();
  const { getItemById, records } = useWorkspaceItems();
  const [, setSearchParams] = useSearchParams();

  const resolution = useMemo(
    () => resolveLinkedAccountItem(linkedAccountItemId, getItemById),
    [getItemById, linkedAccountItemId],
  );

  const linkedListRecord = useMemo(() => {
    if (resolution.status !== "ok") {
      return undefined;
    }
    return (records ?? []).find((record) => record.id === resolution.item.itemId);
  }, [records, resolution]);

  const linkedItem = resolution.status === "ok" ? resolution.item : undefined;
  const linkedEncryptionKey = useResolvedVaultEncryptionKey(linkedItem?.vaultId);
  const linkedFaviconId = linkedItem?.faviconId ?? linkedListRecord?.faviconId;
  const linkedWebsiteUrls = useMemo(() => {
    if (linkedItem) {
      return linkedItem.fields
        .filter((field) => field.type === "url" && field.value.kind === "url")
        .map((field) => (field.value.kind === "url" ? field.value.url.trim() : ""))
        .filter((url) => url.length > 0);
    }
    return linkedListRecord?.urls ?? [];
  }, [linkedItem, linkedListRecord?.urls]);
  const clientIconSrc = useClientWebsiteIconSrc(linkedWebsiteUrls, !linkedFaviconId);
  const faviconUrl = useItemFaviconAttachmentUrl({
    accessToken,
    vaultKey: linkedEncryptionKey,
    vaultId: linkedItem?.vaultId ?? linkedListRecord?.vaultId,
    itemId: linkedItem?.itemId ?? linkedListRecord?.id,
    faviconId: linkedFaviconId,
    enabled: Boolean(linkedEncryptionKey && linkedFaviconId),
  });

  const openLinkedItem = useCallback(() => {
    if (resolution.status !== "ok") {
      return;
    }
    const targetId = resolution.item.itemId;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set(ITEM_QUERY_PARAM, targetId);
        return next;
      },
      { replace: false },
    );
  }, [resolution, setSearchParams]);

  if (resolution.status === "lost") {
    return (
      <span className="text-sm text-muted-foreground">{t("web.items.detail.signInWith.linkLost")}</span>
    );
  }

  if (resolution.status !== "ok") {
    return null;
  }

  return (
    <button
      type="button"
      onClick={openLinkedItem}
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-foreground",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        mutedSurfaceHoverBgClassName,
      )}
      aria-label={t("web.items.detail.signInWith.openAria", { title: resolution.item.title })}
    >
      <ItemRecordFavicon
        categoryId="login"
        title={resolution.item.title}
        faviconId={linkedFaviconId}
        previewImageSrc={faviconUrl.imageSrc ?? clientIconSrc}
        previewLoading={faviconUrl.loading}
        size={20}
        alt=""
      />
      <span className="min-w-0 truncate font-medium">{resolution.item.title}</span>
    </button>
  );
}

export default function ItemSignInWithDetail({
  t,
  itemId,
  linkedAccountItemId,
  linkedAccountItemIds,
  canEdit,
}: ItemSignInWithDetailProps) {
  const { getItemById, updateItemQuiet } = useWorkspaceItems();
  const [clearing, setClearing] = useState(false);

  const ids = useMemo(
    () =>
      readLinkedAccountItemIds({
        linkedAccountItemId,
        linkedAccountItemIds: linkedAccountItemIds ? [...linkedAccountItemIds] : undefined,
      }),
    [linkedAccountItemId, linkedAccountItemIds],
  );

  const handleClear = useCallback(async () => {
    const current = getItemById(itemId);
    if (!current || clearing) {
      return;
    }
    if (readLinkedAccountItemIds(current).length === 0) {
      return;
    }
    setClearing(true);
    try {
      await updateItemQuiet(applyLinkedAccountItemIds(current, []));
    } finally {
      setClearing(false);
    }
  }, [clearing, getItemById, itemId, updateItemQuiet]);

  if (ids.length === 0) {
    return null;
  }

  const hasLostLink = ids.some((id) => resolveLinkedAccountItem(id, getItemById).status === "lost");

  return (
    <div className="flex flex-col gap-2 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="shrink-0 text-sm font-medium text-foreground">
          {t("web.newItemPopup.signInWith.label")}
        </span>
        {ids.map((id) => (
          <LinkedAccountChip key={id} t={t} linkedAccountItemId={id} />
        ))}
      </div>
      {hasLostLink && canEdit ? (
        <div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={clearing}
            onClick={() => {
              void handleClear();
            }}
          >
            {t("web.items.detail.signInWith.clear")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
