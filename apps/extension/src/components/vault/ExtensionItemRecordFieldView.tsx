import type { ExtensionItemListRecord } from "@okkey/vault";
import {
  ItemRecordFavicon,
  LostItemLinkFavicon,
  useItemFaviconAttachmentUrl,
  type KeyFormItemFieldRenderProps,
} from "@okkey/vault-ui";
import {
  cn,
  keyFieldAdditionalOverlayBgClassName,
  mutedSurfaceHoverBgClassName,
  type KeyFieldSurfaceRounding,
} from "@okkey/ui";
import { useMemo, type SVGProps } from "react";

import { useClientWebsiteIconSrc } from "../../lib/useFaviconProvider";

const FAVICON_SIZE = 32;

/** Same surface transition as KeyField (`keyFormFieldSurfaceTransitionClassName`). */
const fieldSurfaceTransitionClassName = "shadow-none transition-[color,box-shadow,border-color]";

/** Same chip chrome as KeyField copy/open overlay. */
const keyFieldOverlayActionBgClassName = "bg-border";
const keyFieldOverlayActionClassName = cn(
  fieldSurfaceTransitionClassName,
  "absolute left-1/2 top-2 block w-max -translate-x-1/2 rounded-[10px]",
);
const keyFieldOverlayActionRowClassName =
  "flex h-5 shrink-0 items-center gap-1 px-2 text-[12px] leading-none [&_svg]:!size-3 [&_svg]:shrink-0 [&_svg]:overflow-visible";
const keyFieldOverlayTriggerClassName =
  "pointer-events-none absolute inset-0 z-10 invisible group-hover/key-field:visible group-hover/key-field:pointer-events-auto focus-visible:outline-none";

/**
 * Same mark as website URL "Open and fill" in the extension list / KeyForm website fields,
 * but with the 24 viewBox so the stroke is not cropped at chip size (12px).
 */
function OpenWebsiteIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      {...props}
    >
      <path
        d="M21 9V3H15M21 3L10 14M18 13V19C18 19.5304 17.7893 20.0391 17.4142 20.4142C17.0391 20.7893 16.5304 21 16 21H5C4.46957 21 3.96086 20.7893 3.58579 20.4142C3.21071 20.0391 3 19.5304 3 19V8C3 7.46957 3.21071 6.96086 3.58579 6.58579C3.96086 6.21071 4.46957 6 5 6H11"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type ExtensionItemRecordFieldViewProps = KeyFormItemFieldRenderProps & {
  t: (key: string, values?: Record<string, string | number | boolean>) => string;
  records: readonly ExtensionItemListRecord[];
  onOpenItem: (itemId: string) => void;
  apiBaseUrl: string;
  accessToken: string;
  resolveVaultKey: (vaultId: string) => Uint8Array | null | undefined;
  /** Hide the current item from self-links. */
  excludeItemId?: string;
};

function LinkedItemFavicon(props: {
  record: ExtensionItemListRecord;
  apiBaseUrl: string;
  accessToken: string;
  vaultKey: Uint8Array | null | undefined;
}) {
  const faviconUrl = useItemFaviconAttachmentUrl({
    apiBaseUrl: props.apiBaseUrl,
    accessToken: props.accessToken,
    vaultKey: props.vaultKey,
    vaultId: props.record.vaultId,
    itemId: props.record.id,
    faviconId: props.record.faviconId,
    enabled: Boolean(props.vaultKey && props.record.faviconId),
  });
  const clientIconSrc = useClientWebsiteIconSrc(
    props.apiBaseUrl,
    props.record.urls,
    !props.record.faviconId,
  );

  return (
    <ItemRecordFavicon
      categoryId={props.record.categoryId}
      title={props.record.title}
      faviconId={props.record.faviconId}
      previewImageSrc={faviconUrl.imageSrc ?? clientIconSrc}
      previewLoading={faviconUrl.loading}
      size={FAVICON_SIZE}
      alt=""
    />
  );
}

/**
 * View-only renderer for KeyForm `item` ("Запись") fields in the extension popup.
 * Edit opens in web; SavePrompt uses a dedicated linked-account control.
 */
export function ExtensionItemRecordFieldView({
  t,
  field,
  mode,
  sectionVariant,
  surfaceRounding,
  className,
  records,
  onOpenItem,
  apiBaseUrl,
  accessToken,
  resolveVaultKey,
  excludeItemId,
}: ExtensionItemRecordFieldViewProps) {
  const itemId = typeof field.value === "string" ? field.value.trim() : "";

  const selected = useMemo(() => {
    if (!itemId) {
      return null;
    }
    // Include soft-deleted (Recently deleted) so the link still opens; purged ids stay lost.
    return records.find((record) => record.id === itemId) ?? null;
  }, [itemId, records]);

  if (!itemId || mode !== "view") {
    return null;
  }

  const rounding: KeyFieldSurfaceRounding | undefined = surfaceRounding;
  const canOpen = Boolean(selected) && selected?.id !== excludeItemId;
  const isAdditional = sectionVariant === "additional";

  return (
    <div
      className={cn(
        "group/key-field -mt-px flex min-w-0 items-center gap-2.5 border-x border-y border-x-transparent border-y-border bg-transparent px-4 py-2",
        fieldSurfaceTransitionClassName,
        rounding?.roundTop && "rounded-t-xl",
        rounding?.roundBottom && "rounded-b-xl",
        canOpen && [
          "relative overflow-visible",
          "group-hover/key-field:z-20",
          isAdditional ? mutedSurfaceHoverBgClassName : "hover:bg-secondary",
          // Match KeyField: focus ring only via focus-within, not a permanent hover chrome.
          "focus-within:relative focus-within:z-20",
          "focus-within:border-x-[color:var(--accent-active)] focus-within:!border-y-[color:var(--accent-active)]",
          "focus-within:shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))]",
        ],
        className,
      )}
    >
      {canOpen && selected ? (
        <button
          type="button"
          className={keyFieldOverlayTriggerClassName}
          onClick={() => onOpenItem(selected.id)}
          aria-label={t("web.items.detail.signInWith.openAria", {
            title: selected.title,
          })}
        >
          <span
            className={cn(
              keyFieldOverlayActionClassName,
              isAdditional ? keyFieldAdditionalOverlayBgClassName : keyFieldOverlayActionBgClassName,
            )}
          >
            <span className={keyFieldOverlayActionRowClassName}>
              {t("web.keyForm.openItem")}
              <OpenWebsiteIcon />
            </span>
          </span>
        </button>
      ) : null}
      {selected ? (
        <>
          <LinkedItemFavicon
            record={selected}
            apiBaseUrl={apiBaseUrl}
            accessToken={accessToken}
            vaultKey={resolveVaultKey(selected.vaultId)}
          />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-sm font-medium leading-5">{selected.title}</span>
            {selected.description ? (
              <span className="truncate text-sm leading-5 text-muted-foreground">
                {selected.description}
              </span>
            ) : (
              <span className="h-5" aria-hidden />
            )}
          </span>
        </>
      ) : (
        <>
          <LostItemLinkFavicon size={FAVICON_SIZE} alt="" />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-sm font-medium leading-5 text-muted-foreground">
              {t("web.items.detail.signInWith.linkLost")}
            </span>
            <span className="h-5" aria-hidden />
          </span>
        </>
      )}
    </div>
  );
}
