import type { WebMessageValues } from "@okkey/i18n";
import { generateEntityId } from "@okkey/types";
import {
  Button,
  KeyField,
  KeySection,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  type KeyFieldTypeOption,
} from "@okkey/ui";
import { normalizeLinkedAccountItemIds } from "@okkey/vault-ui";
import { Trash2Icon } from "lucide-react";
import { useEffect, useMemo, useState, type SVGProps } from "react";

import { useAuthVault } from "../../auth/AuthVaultContext";
import { useClientWebsiteIconSrc } from "../../items/faviconMode";
import { useItemFaviconAttachmentUrl } from "../../items/useItemFaviconAttachmentUrl";
import { useResolvedVaultEncryptionKey } from "../../items/useResolvedVaultEncryptionKey";
import { useWorkspaceItems } from "../../items/WorkspaceItemsContext";
import { CapsuleSearchIcon } from "../capsules/capsuleIcons";
import ItemRecordFavicon from "./ItemRecordFavicon";

export type SignInWithOption = {
  id: string;
  title: string;
  description: string;
  urls: string[];
  vaultId: string;
  faviconId?: string;
};

type SignInWithSlot = {
  key: string;
  itemId: string | null;
};

type SignInWithFieldProps = {
  t: (messageKey: string, values?: WebMessageValues) => string;
  value: readonly string[];
  onValueChange: (next: string[]) => void;
  /** Exclude this item id from the picker (self). */
  excludeItemId?: string;
  disabled?: boolean;
};

const addAccountFieldTypes: readonly KeyFieldTypeOption[] = [
  { id: "linked-account", label: "Account", group: "general" },
];

function SignInWithOptionRow({ option }: { option: SignInWithOption }) {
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
        categoryId="login"
        title={option.title}
        faviconId={option.faviconId}
        previewImageSrc={faviconUrl.imageSrc ?? clientIconSrc}
        previewLoading={faviconUrl.loading}
        size={20}
        alt=""
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium leading-5">{option.title}</span>
        {option.description ? (
          <span className="truncate text-sm text-muted-foreground">{option.description}</span>
        ) : null}
      </span>
    </>
  );
}

function SearchIcon(props: SVGProps<SVGSVGElement>) {
  return <CapsuleSearchIcon {...props} />;
}

function slotsFromValues(values: readonly string[]): SignInWithSlot[] {
  const ids = normalizeLinkedAccountItemIds(values);
  if (ids.length === 0) {
    return [{ key: generateEntityId(), itemId: null }];
  }
  return ids.map((itemId) => ({ key: itemId, itemId }));
}

function selectedIdsFromSlots(slots: readonly SignInWithSlot[]): string[] {
  return normalizeLinkedAccountItemIds(slots.map((slot) => slot.itemId));
}

export default function SignInWithField({
  t,
  value,
  onValueChange,
  excludeItemId,
  disabled,
}: SignInWithFieldProps) {
  const { records } = useWorkspaceItems();
  const normalizedValue = useMemo(() => normalizeLinkedAccountItemIds(value), [value]);
  const valueKey = normalizedValue.join("\0");
  const [slots, setSlots] = useState<SignInWithSlot[]>(() => slotsFromValues(normalizedValue));
  const [searchBySlot, setSearchBySlot] = useState<Record<string, string>>({});
  const [openSlotKey, setOpenSlotKey] = useState<string | null>(null);

  useEffect(() => {
    setSlots(slotsFromValues(normalizedValue));
    setSearchBySlot({});
    setOpenSlotKey(null);
  }, [valueKey]);

  const options = useMemo((): SignInWithOption[] => {
    return (records ?? [])
      .filter(
        (record) =>
          record.categoryId === "login" &&
          !record.deleted &&
          (!excludeItemId || record.id !== excludeItemId),
      )
      .map((record) => ({
        id: record.id,
        title: record.title,
        description: record.description,
        urls: record.urls,
        vaultId: record.vaultId,
        faviconId: record.faviconId,
      }))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  }, [excludeItemId, records]);

  const optionsById = useMemo(() => {
    const map = new Map<string, SignInWithOption>();
    for (const option of options) {
      map.set(option.id, option);
    }
    return map;
  }, [options]);

  const commitSlots = (nextSlots: SignInWithSlot[]) => {
    setSlots(nextSlots);
    onValueChange(selectedIdsFromSlots(nextSlots));
  };

  const updateSlotSearch = (slotKey: string, nextSearch: string) => {
    setSearchBySlot((current) => ({ ...current, [slotKey]: nextSearch }));
    setOpenSlotKey(nextSearch ? slotKey : null);
  };

  const selectOption = (slotKey: string, itemId: string) => {
    const nextSlots = slots.map((slot) => (slot.key === slotKey ? { ...slot, itemId } : slot));
    setSearchBySlot((current) => {
      const { [slotKey]: _removed, ...rest } = current;
      return rest;
    });
    setOpenSlotKey(null);
    commitSlots(nextSlots);
  };

  const removeSlot = (slotKey: string) => {
    const remaining = slots.filter((slot) => slot.key !== slotKey);
    const nextSlots = remaining.length > 0 ? remaining : [{ key: generateEntityId(), itemId: null }];
    setSearchBySlot((current) => {
      const { [slotKey]: _removed, ...rest } = current;
      return rest;
    });
    if (openSlotKey === slotKey) {
      setOpenSlotKey(null);
    }
    commitSlots(nextSlots);
  };

  const addSlot = () => {
    if (disabled) {
      return;
    }
    const nextKey = generateEntityId();
    setSlots((current) => [...current, { key: nextKey, itemId: null }]);
    setOpenSlotKey(null);
  };

  const hasPendingSearchSlot = slots.some((slot) => slot.itemId == null);
  const canAddAccount = !disabled && !hasPendingSearchSlot && slots.some((slot) => Boolean(slot.itemId));

  return (
    <KeySection
      title={t("web.newItemPopup.signInWith.label")}
      mode="edit"
      variant="primary"
      addFieldLabel={t("web.newItemPopup.signInWith.addAccount")}
      fieldTypes={addAccountFieldTypes}
      onAddField={canAddAccount ? () => addSlot() : undefined}
    >
      {slots.map((slot) => {
        const selected = slot.itemId ? optionsById.get(slot.itemId) : undefined;
        const selectedIds = new Set(selectedIdsFromSlots(slots));
        if (slot.itemId) {
          selectedIds.delete(slot.itemId);
        }
        const search = searchBySlot[slot.key] ?? "";
        const query = search.trim().toLocaleLowerCase();
        const availableOptions = options.filter((option) => {
          if (selectedIds.has(option.id)) {
            return false;
          }
          if (!query) {
            return true;
          }
          return (
            option.title.toLocaleLowerCase().includes(query) ||
            option.description.toLocaleLowerCase().includes(query)
          );
        });

        if (slot.itemId) {
          return (
            <div
              key={slot.key}
              className="flex min-w-0 items-center gap-3 border-b border-border px-4 py-3 last:border-b-0"
            >
              {selected ? (
                <SignInWithOptionRow option={selected} />
              ) : (
                <>
                  <ItemRecordFavicon categoryId="login" title={slot.itemId} size={20} alt="" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-sm font-medium text-muted-foreground">
                      {t("web.items.detail.signInWith.linkLost")}
                    </span>
                  </span>
                </>
              )}
              <Button
                type="button"
                size="iconSm"
                variant="ghost"
                disabled={disabled}
                className="text-destructive hover:text-destructive"
                aria-label={t("web.newItemPopup.signInWith.removeAria")}
                onClick={() => removeSlot(slot.key)}
              >
                <Trash2Icon />
              </Button>
            </div>
          );
        }

        return (
          <Popover
            key={slot.key}
            open={!disabled && openSlotKey === slot.key && Boolean(search)}
            onOpenChange={(open) => {
              if (!open && openSlotKey === slot.key) {
                setOpenSlotKey(null);
              }
            }}
          >
            <PopoverTrigger asChild>
              <div onClick={(event) => event.preventDefault()}>
                <KeyField
                  className="border-b-transparent"
                  label={t("web.newItemPopup.signInWith.searchLabel")}
                  mode="edit"
                  editableValue
                  leading={<SearchIcon />}
                  value={search}
                  disabled={disabled}
                  onValueChange={(next) => updateSlotSearch(slot.key, next)}
                  onValueFocus={() => {
                    if (search) {
                      setOpenSlotKey(slot.key);
                    }
                  }}
                  valuePlaceholder={t("web.newItemPopup.signInWith.search")}
                />
              </div>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={8}
              className="w-[var(--radix-popover-trigger-width)]"
              onOpenAutoFocus={(event) => event.preventDefault()}
            >
              <ScrollArea className="max-h-64">
                <div className="flex flex-col p-1 pr-3">
                  {availableOptions.length ? (
                    availableOptions.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className="flex w-full min-w-0 items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-muted"
                        onClick={() => selectOption(slot.key, option.id)}
                      >
                        <SignInWithOptionRow option={option} />
                      </button>
                    ))
                  ) : (
                    <p className="px-3 py-4 text-sm text-muted-foreground">
                      {t("web.newItemPopup.signInWith.searchEmpty")}
                    </p>
                  )}
                </div>
              </ScrollArea>
            </PopoverContent>
          </Popover>
        );
      })}
    </KeySection>
  );
}
