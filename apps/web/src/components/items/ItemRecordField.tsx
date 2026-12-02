import type { WebMessageValues } from "@okkey/i18n";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
  KeyField,
  Popover,
  PopoverAnchor,
  PopoverContent,
  ScrollArea,
  cn,
  getKeyFieldSurfaceRounding,
  keyFieldAdditionalOverlayBgClassName,
  mutedSurfaceHoverBgClassName,
  type KeyFieldSurfaceRounding,
} from "@okkey/ui";
import type { KeyFormItemFieldRenderProps } from "@okkey/vault-ui";
import { forwardRef, useCallback, useMemo, useState, type ComponentPropsWithoutRef, type SVGProps } from "react";
import { useSearchParams } from "react-router-dom";

import { useAuthVault } from "../../auth/AuthVaultContext";
import { useClientWebsiteIconSrc } from "../../items/faviconMode";
import { useItemFaviconAttachmentUrl } from "../../items/useItemFaviconAttachmentUrl";
import { useResolvedVaultEncryptionKey } from "../../items/useResolvedVaultEncryptionKey";
import { useWorkspaceItems } from "../../items/WorkspaceItemsContext";
import { ITEM_QUERY_PARAM } from "../../routes/paths";
import { CapsuleCheckIcon, CapsuleSearchIcon } from "../capsules/capsuleIcons";
import { getCategoryLabel } from "./NewItemCategoryCard";
import { ITEM_CATEGORY_DEFINITIONS } from "./itemCategoryCatalog";
import ItemRecordFavicon from "./ItemRecordFavicon";

export type ItemRecordOption = {
  id: string;
  title: string;
  description: string;
  categoryId: string;
  urls: string[];
  vaultId: string;
  faviconId?: string;
};

type ItemRecordFieldProps = KeyFormItemFieldRenderProps & {
  t: (messageKey: string, values?: WebMessageValues) => string;
  excludeItemId?: string;
  /** Already selected item ids in the same section (exclude from picker). */
  excludeSelectedIds?: readonly string[];
};

const FAVICON_SIZE = 32;

function SearchIcon(props: SVGProps<SVGSVGElement>) {
  return <CapsuleSearchIcon {...props} />;
}

function GripIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <circle cx="9" cy="5" r="1.4" />
      <circle cx="15" cy="5" r="1.4" />
      <circle cx="9" cy="12" r="1.4" />
      <circle cx="15" cy="12" r="1.4" />
      <circle cx="9" cy="19" r="1.4" />
      <circle cx="15" cy="19" r="1.4" />
    </svg>
  );
}

/** Same gear mark as KeyFormEditor secret-field settings. */
function GearIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden {...props}>
      <path
        d="M8.14667 1.33325H7.85333C7.49971 1.33325 7.16057 1.47373 6.91053 1.72378C6.66048 1.97382 6.52 2.31296 6.52 2.66659V2.78659C6.51976 3.0204 6.45804 3.25005 6.34103 3.45248C6.22401 3.65491 6.05583 3.82301 5.85333 3.93992L5.56667 4.10659C5.36398 4.22361 5.13405 4.28522 4.9 4.28522C4.66595 4.28522 4.43603 4.22361 4.23333 4.10659L4.13333 4.05325C3.82738 3.87676 3.46389 3.82888 3.12267 3.92012C2.78145 4.01137 2.49037 4.23428 2.31333 4.53992L2.16667 4.79325C1.99018 5.09921 1.9423 5.46269 2.03354 5.80392C2.12478 6.14514 2.34769 6.43622 2.65333 6.61325L2.75333 6.67992C2.95485 6.79626 3.12241 6.96331 3.23937 7.16447C3.35632 7.36563 3.4186 7.5939 3.42 7.82658V8.16658C3.42093 8.40153 3.35977 8.63255 3.2427 8.83626C3.12563 9.03996 2.95681 9.20911 2.75333 9.32658L2.65333 9.38658C2.34769 9.56362 2.12478 9.8547 2.03354 10.1959C1.9423 10.5371 1.99018 10.9006 2.16667 11.2066L2.31333 11.4599C2.49037 11.7656 2.78145 11.9885 3.12267 12.0797C3.46389 12.171 3.82738 12.1231 4.13333 11.9466L4.23333 11.8933C4.43603 11.7762 4.66595 11.7146 4.9 11.7146C5.13405 11.7146 5.36398 11.7762 5.56667 11.8933L5.85333 12.0599C6.05583 12.1768 6.22401 12.3449 6.34103 12.5474C6.45804 12.7498 6.51976 12.9794 6.52 13.2133V13.3333C6.52 13.6869 6.66048 14.026 6.91053 14.2761C7.16057 14.5261 7.49971 14.6666 7.85333 14.6666H8.14667C8.50029 14.6666 8.83943 14.5261 9.08948 14.2761C9.33953 14.026 9.48 13.6869 9.48 13.3333V13.2133C9.48024 12.9794 9.54196 12.7498 9.65898 12.5474C9.77599 12.3449 9.94418 12.1768 10.1467 12.0599L10.4333 11.8933C10.636 11.7762 10.866 11.7146 11.1 11.7146C11.3341 11.7146 11.564 11.7762 11.7667 11.8933L11.8667 11.9466C12.1726 12.1231 12.5361 12.171 12.8773 12.0797C13.2186 11.9885 13.5096 11.7656 13.6867 11.4599L13.8333 11.1999C14.0098 10.894 14.0577 10.5305 13.9665 10.1893C13.8752 9.84803 13.6523 9.55695 13.3467 9.37992L13.2467 9.32658C13.0432 9.20911 12.8744 9.03996 12.7573 8.83626C12.6402 8.63255 12.5791 8.40153 12.58 8.16658V7.83325C12.5791 7.5983 12.6402 7.36728 12.7573 7.16358C12.8744 6.95988 13.0432 6.79072 13.2467 6.67325L13.3467 6.61325C13.6523 6.43622 13.8752 6.14514 13.9665 5.80392C14.0577 5.46269 14.0098 5.09921 13.8333 4.79325L13.6867 4.53992C13.5096 4.23428 13.2186 4.01137 12.8773 3.92012C12.5361 3.82888 12.1726 3.87676 11.8667 4.05325L11.7667 4.10659C11.564 4.22361 11.3341 4.28522 11.1 4.28522C10.866 4.28522 10.636 4.22361 10.4333 4.10659L10.1467 3.93992C9.94418 3.82301 9.77599 3.65491 9.65898 3.45248C9.54196 3.25005 9.48024 3.0204 9.48 2.78659V2.66659C9.48 2.31296 9.33953 1.97382 9.08948 1.72378C8.83943 1.47373 8.50029 1.33325 8.14667 1.33325Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8 9.99992C9.10457 9.99992 10 9.10449 10 7.99992C10 6.89535 9.10457 5.99992 8 5.99992C6.89543 5.99992 6 6.89535 6 7.99992C6 9.10449 6.89543 9.99992 8 9.99992Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Same trash mark as KeyFormEditor field delete. */
function TrashIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden {...props}>
      <path
        d="M2 3.99992H14M12.6667 3.99992V13.3333C12.6667 13.9999 12 14.6666 11.3333 14.6666H4.66667C4 14.6666 3.33333 13.9999 3.33333 13.3333V3.99992M5.33333 3.99992V2.66659C5.33333 1.99992 6 1.33325 6.66667 1.33325H9.33333C10 1.33325 10.6667 1.99992 10.6667 2.66659V3.99992M6.66667 7.33325V11.3333M9.33333 7.33325V11.3333"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Same external-open mark as KeyFormEditor website fields. */
function OpenItemIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden {...props}>
      <path
        d="M14 6V2H10M14 2L6.66667 9.33333M12 8.66667V12.6667C12 13.0203 11.8595 13.3594 11.6095 13.6095C11.3594 13.8595 11.0203 14 10.6667 14H3.33333C2.97971 14 2.64057 13.8595 2.39052 13.6095C2.14048 13.3594 2 13.0203 2 12.6667V5.33333C2 4.97971 2.14048 4.64057 2.39052 4.39052C2.64057 4.14048 2.97971 4 3.33333 4H7.33333"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Matches KeyField hover overlay chip (not exported from @okkey/ui). */
const itemFieldOverlayActionClassName =
  "absolute left-1/2 top-2 block w-max -translate-x-1/2 rounded-[10px] bg-border transition-[background-color,box-shadow,border-color,color] duration-150 ease-out";
const itemFieldOverlayActionRowClassName =
  "flex h-5 shrink-0 items-center gap-1 px-2 text-[12px] leading-none [&_svg]:!size-3 [&_svg]:shrink-0";
const itemFieldOverlayTriggerClassName =
  "pointer-events-none absolute inset-0 z-10 invisible group-hover/key-field:visible group-hover/key-field:pointer-events-auto focus-visible:outline-none";

function ItemRecordOptionRow({ option }: { option: ItemRecordOption }) {
  const { accessToken } = useAuthVault();
  const vaultKey = useResolvedVaultEncryptionKey(option.vaultId);
  const faviconUrl = useItemFaviconAttachmentUrl({
    accessToken,
    vaultKey,
    vaultId: option.vaultId,
    itemId: option.id,
    faviconId: option.faviconId,
    enabled: Boolean(vaultKey && option.faviconId),
  });
  const clientIconSrc = useClientWebsiteIconSrc(option.urls, !option.faviconId);
  return (
    <>
      <ItemRecordFavicon
        categoryId={option.categoryId}
        title={option.title}
        faviconId={option.faviconId}
        previewImageSrc={faviconUrl.imageSrc ?? clientIconSrc}
        previewLoading={faviconUrl.loading}
        size={FAVICON_SIZE}
        alt=""
      />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-sm font-medium leading-5">{option.title}</span>
        {option.description ? (
          <span className="truncate text-sm leading-5 text-muted-foreground">{option.description}</span>
        ) : (
          <span className="h-5" aria-hidden />
        )}
      </span>
    </>
  );
}

type FieldActionButtonProps = ComponentPropsWithoutRef<typeof Button> & {
  label: string;
  destructive?: boolean;
  sectionVariant: "primary" | "additional";
  menuOpen?: boolean;
};

/** Same chrome button as KeyFormEditor — must forward props for DropdownMenuTrigger asChild. */
const FieldActionButton = forwardRef<HTMLButtonElement, FieldActionButtonProps>(
  function FieldActionButton(
    {
      label,
      destructive = false,
      sectionVariant,
      menuOpen = false,
      className,
      onMouseDown,
      children,
      type = "button",
      variant = "ghost",
      size = "iconSm",
      ...props
    },
    ref,
  ) {
    return (
      <Button
        ref={ref}
        type={type}
        variant={variant}
        size={size}
        className={cn(
          "size-8 min-h-8 min-w-8",
          destructive ? "text-destructive hover:text-destructive" : "text-muted-foreground hover:text-foreground",
          sectionVariant === "additional" && "hover:!bg-card",
          menuOpen && "!bg-white text-foreground hover:!bg-white dark:!bg-card dark:hover:!bg-card",
          className,
        )}
        aria-label={label}
        onMouseDown={(event) => {
          event.preventDefault();
          onMouseDown?.(event);
        }}
        {...props}
      >
        {children}
      </Button>
    );
  },
);

function CategoryFilterMenu({
  t,
  selectedCategoryIds,
  sectionVariant,
  onChange,
}: {
  t: (messageKey: string, values?: WebMessageValues) => string;
  selectedCategoryIds: readonly string[] | undefined;
  sectionVariant: "primary" | "additional";
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const allIds = ITEM_CATEGORY_DEFINITIONS.map((category) => category.id);
  const selected = selectedCategoryIds?.length ? new Set(selectedCategoryIds) : new Set(allIds);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>
        <FieldActionButton
          label={t("web.keyForm.itemFilterAria")}
          sectionVariant={sectionVariant}
          menuOpen={open}
        >
          <GearIcon className="size-4" />
        </FieldActionButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="min-w-56 overflow-hidden p-1">
        <ScrollArea className="max-h-64">
          <DropdownMenuGroup className="pr-3">
            {ITEM_CATEGORY_DEFINITIONS.map((category) => {
              const checked = selected.has(category.id);
              return (
                <DropdownMenuItem
                  key={category.id}
                  className="gap-2"
                  onSelect={(event) => {
                    event.preventDefault();
                    const nextSelected = new Set(selected);
                    if (checked) {
                      nextSelected.delete(category.id);
                    } else {
                      nextSelected.add(category.id);
                    }
                    if (nextSelected.size === 0) {
                      return;
                    }
                    const nextIds = allIds.filter((id) => nextSelected.has(id));
                    onChange(nextIds.length === allIds.length ? [] : nextIds);
                  }}
                >
                  {checked ? (
                    <CapsuleCheckIcon className="size-4 shrink-0" />
                  ) : (
                    <span className="size-4 shrink-0" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate">{getCategoryLabel(t, category)}</span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        </ScrollArea>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function ItemRecordField({
  t,
  field,
  mode,
  sectionVariant,
  surfaceRounding,
  onItemIdChange,
  onCategoryIdsChange,
  onClear,
  reorderable = false,
  dragHandleProps,
  className,
  excludeItemId,
  excludeSelectedIds = [],
}: ItemRecordFieldProps) {
  const { records } = useWorkspaceItems();
  const [, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [resultsOpen, setResultsOpen] = useState(false);
  const itemId = typeof field.value === "string" ? field.value.trim() : "";
  const lockedFilter = Boolean(field.itemCategoryFilterLocked);
  const categoryFilter = field.itemCategoryIds;

  const openLinkedItem = useCallback(() => {
    if (!itemId) {
      return;
    }
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set(ITEM_QUERY_PARAM, itemId);
        return next;
      },
      { replace: false },
    );
  }, [itemId, setSearchParams]);

  const options = useMemo((): ItemRecordOption[] => {
    const allowed =
      categoryFilter && categoryFilter.length > 0 ? new Set(categoryFilter) : null;
    const excluded = new Set(
      [excludeItemId, ...excludeSelectedIds].filter((id): id is string => Boolean(id && id !== itemId)),
    );
    return (records ?? [])
      .filter(
        (record) =>
          !record.deleted &&
          !excluded.has(record.id) &&
          (!allowed || allowed.has(record.categoryId)),
      )
      .map((record) => ({
        id: record.id,
        title: record.title,
        description: record.description,
        categoryId: record.categoryId,
        urls: record.urls,
        vaultId: record.vaultId,
        faviconId: record.faviconId,
      }))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  }, [categoryFilter, excludeItemId, excludeSelectedIds, itemId, records]);

  const selected = useMemo(
    () => options.find((option) => option.id === itemId) ?? null,
    [itemId, options],
  );

  const selectedFromRecords = useMemo(() => {
    if (selected || !itemId) {
      return selected;
    }
    const record = (records ?? []).find((entry) => entry.id === itemId);
    if (!record) {
      return null;
    }
    return {
      id: record.id,
      title: record.title,
      description: record.description,
      categoryId: record.categoryId,
      urls: record.urls,
      vaultId: record.vaultId,
      faviconId: record.faviconId,
    } satisfies ItemRecordOption;
  }, [itemId, records, selected]);

  const query = search.trim().toLocaleLowerCase();
  const filteredOptions = useMemo(() => {
    if (!query) {
      return options;
    }
    return options.filter(
      (option) =>
        option.title.toLocaleLowerCase().includes(query) ||
        option.description.toLocaleLowerCase().includes(query),
    );
  }, [options, query]);

  const rounding: KeyFieldSurfaceRounding | undefined =
    surfaceRounding ??
    getKeyFieldSurfaceRounding({
      mode,
      sectionVariant,
      sectionTitle: "title",
      editableTitle: true,
      fieldIndex: 0,
      fieldsCount: 1,
      canAddField: true,
    });

  const canReorder = mode === "edit" && reorderable;

  if (itemId) {
    const canOpenLinkedItem = mode === "view" && Boolean(selectedFromRecords);
    return (
      <div
        className={cn(
          "group/key-field -mt-px flex min-w-0 items-center gap-2.5 border-x border-y border-x-transparent border-y-border bg-transparent px-4 py-2",
          // Same surface transition as KeyField so focus border/ring ease in.
          "shadow-none transition-[color,box-shadow,border-color]",
          rounding?.roundTop && "rounded-t-xl",
          rounding?.roundBottom && "rounded-b-xl",
          canOpenLinkedItem && [
            "relative overflow-visible",
            "group-hover/key-field:z-20",
            sectionVariant === "additional" ? mutedSurfaceHoverBgClassName : "hover:bg-secondary",
            "focus-within:relative focus-within:z-20",
            "focus-within:border-x-[color:var(--accent-active)] focus-within:!border-y-[color:var(--accent-active)]",
            "focus-within:shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))]",
          ],
          className,
        )}
      >
        {canOpenLinkedItem ? (
          <button
            type="button"
            className={itemFieldOverlayTriggerClassName}
            onClick={openLinkedItem}
            aria-label={t("web.items.detail.signInWith.openAria", {
              title: selectedFromRecords?.title ?? "",
            })}
          >
            <span
              className={cn(
                itemFieldOverlayActionClassName,
                sectionVariant === "additional" && keyFieldAdditionalOverlayBgClassName,
              )}
            >
              <span className={itemFieldOverlayActionRowClassName}>
                {t("web.keyForm.openItem")}
                <OpenItemIcon className="size-4" />
              </span>
            </span>
          </button>
        ) : null}
        {canReorder ? (
          <span
            className={cn(
              "-ml-2 flex size-4 shrink-0 touch-none items-center justify-center text-muted-foreground/70",
              "cursor-grab active:cursor-grabbing",
              dragHandleProps?.className,
            )}
            aria-hidden
            data-key-field-drag-handle
            {...dragHandleProps}
          >
            <GripIcon className="size-4" />
          </span>
        ) : null}
        {selectedFromRecords ? (
          <ItemRecordOptionRow option={selectedFromRecords} />
        ) : (
          <>
            <ItemRecordFavicon categoryId="login" title={itemId} size={FAVICON_SIZE} alt="" />
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="truncate text-sm font-medium leading-5 text-muted-foreground">
                {t("web.items.detail.signInWith.linkLost")}
              </span>
              <span className="h-5" aria-hidden />
            </span>
          </>
        )}
        {mode === "edit" ? (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <FieldActionButton
              label={t("web.newItemPopup.signInWith.removeAria")}
              destructive
              sectionVariant={sectionVariant}
              onClick={() => {
                setSearch("");
                setResultsOpen(false);
                onItemIdChange("");
              }}
            >
              <TrashIcon className="size-4" />
            </FieldActionButton>
          </div>
        ) : null}
      </div>
    );
  }

  if (mode !== "edit") {
    return null;
  }

  return (
    <Popover
      open={resultsOpen && Boolean(search)}
      onOpenChange={(open) => {
        if (!open) {
          setResultsOpen(false);
        }
      }}
    >
      {/* Anchor (not Trigger) so gear/delete actions aren't swallowed by the popover. */}
      <PopoverAnchor asChild>
        <KeyField
          label={t("web.keyForm.fieldLabels.item")}
          mode="edit"
          editableValue
          reorderable={canReorder}
          dragHandleProps={dragHandleProps}
          leading={<SearchIcon />}
          value={search}
          onValueChange={(next) => {
            setSearch(next);
            setResultsOpen(Boolean(next));
          }}
          onValueFocus={() => {
            if (search) {
              setResultsOpen(true);
            }
          }}
          valuePlaceholder={t("web.keyForm.fieldPlaceholders.item")}
          surfaceRounding={rounding}
          className={className}
          actions={
            <>
              {lockedFilter ? null : (
                <CategoryFilterMenu
                  t={t}
                  selectedCategoryIds={categoryFilter}
                  sectionVariant={sectionVariant}
                  onChange={onCategoryIdsChange}
                />
              )}
              <FieldActionButton
                label={t("web.newItemPopup.signInWith.removeAria")}
                destructive
                sectionVariant={sectionVariant}
                onClick={() => onClear()}
              >
                <TrashIcon className="size-4" />
              </FieldActionButton>
            </>
          }
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="w-[var(--radix-popover-trigger-width)]"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <ScrollArea className="max-h-64">
          <div className="flex flex-col p-1 pr-3">
            {filteredOptions.length ? (
              filteredOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className="flex w-full min-w-0 items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-muted"
                  onClick={() => {
                    onItemIdChange(option.id);
                    setSearch("");
                    setResultsOpen(false);
                  }}
                >
                  <ItemRecordOptionRow option={option} />
                </button>
              ))
            ) : (
              <p className="px-3 py-4 text-sm text-muted-foreground">
                {t("web.capsules.popup.itemsNotFound")}
              </p>
            )}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
