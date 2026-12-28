import { formatWebMessage, type WebLocale } from "@okkey/i18n";
import { ITEM_CATEGORY_LOGIN, type ItemPlaintextV2 } from "@okkey/types";
import {
  Input,
  PortalContainerProvider,
  ScrollArea,
  Spinner,
  cn,
  getScrollAreaViewport,
  readPopupScrollEdges,
} from "@okkey/ui";
import {
  ItemRecordFavicon,
  KeyFormEditor,
  NO_LINKED_ACCOUNT_VALUE,
  SIGN_IN_WITH_SECTION_ID,
  createKeyFormEditorMessages,
  createLocalizedKeyFieldTypes,
  filterKeyFieldTypesForFilesEnabled,
  itemPlaintextToKeyFormSections,
  keyFormSectionsToItemPlaintext,
  normalizeLinkedAccountItemId,
  type KeyFormEditorSection,
} from "@okkey/vault-ui";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  AUTOFILL_MSG,
  type AutofillLoginLinkTarget,
  type AutofillSaveFormDraftItem,
} from "../../lib/autofillMessages";
import { preselectLinkedAccountItemId } from "../../lib/linkedAccountSave";
import { requestTotpQrScanFromPage } from "../../lib/totpQrScanMessages";
import { useRadixScrollAreaScrollEdges } from "../../lib/useRadixScrollAreaScrolled";
import { SavePromptSignInWithField } from "./SavePromptSignInWithField";

export type SavePromptKeyFormQuery = {
  kind: "create" | "update";
  title: string;
  username: string;
  password: string;
  websiteUrl: string;
  vaultId?: string;
  itemId?: string;
  linkedAccountItemId?: string;
  oauthDetected?: boolean;
  oauthProviderHint?: string;
};

export type SavePromptKeyFormHandle = {
  submit: () => Promise<boolean>;
  /** Switch between "create" and "update" while keeping each mode's edited data. */
  switchKind: (next: "create" | "update") => void;
};

/** Edited form state kept per mode so switching back and forth loses nothing. */
type KeyFormModeSnapshot = {
  baseItem: ItemPlaintextV2;
  recordName: string;
  sections: KeyFormEditorSection[];
  linkedAccountItemId: string;
  loginLinkTargets: AutofillLoginLinkTarget[];
};

export type SavePromptKeyFormProps = {
  query: SavePromptKeyFormQuery;
  /** Existing login targeted by "update" mode (needed when the form starts in "create"). */
  existingItemId?: string;
  /** Extension UI locale from chrome.storage (not navigator.language). */
  locale: WebLocale;
  /** Site / stored favicon preview (same source as the compact save card). */
  iconUrl?: string;
  /** Create-mode vault id from the panel picker (read at submit — picker stays outside). */
  getVaultId?: () => string | undefined;
  /** Outside the scroll area so portaled overlays are not clipped. */
  portalContainer?: Element | null;
  /** Fires when `[data-save-path]` is in the DOM (content script fills vault breadcrumbs). */
  onPathHostReady?: () => void;
  /** Closes the vault menu when the form body scrolls (menu is portaled). */
  onScrollBody?: () => void;
  onSaved: () => void;
  onLocked: () => void;
};

function t(locale: WebLocale, key: string, values?: Record<string, string | number | boolean>): string {
  try {
    return formatWebMessage(locale, key, values);
  } catch {
    return key;
  }
}

function draftToItem(draft: AutofillSaveFormDraftItem): ItemPlaintextV2 {
  return {
    schemaVersion: draft.schemaVersion as ItemPlaintextV2["schemaVersion"],
    itemId: draft.itemId,
    vaultId: draft.vaultId,
    title: draft.title,
    categoryId: draft.categoryId,
    createdAtMs: draft.createdAtMs,
    updatedAtMs: draft.updatedAtMs,
    sections: draft.sections as ItemPlaintextV2["sections"],
    fields: draft.fields as ItemPlaintextV2["fields"],
    ...(draft.tags ? { tags: draft.tags } : {}),
    ...(draft.faviconId ? { faviconId: draft.faviconId } : {}),
    ...(draft.faviconSource
      ? { faviconSource: draft.faviconSource as ItemPlaintextV2["faviconSource"] }
      : {}),
    ...(draft.linkedAccountItemId ? { linkedAccountItemId: draft.linkedAccountItemId } : {}),
  };
}

function itemToDraft(item: ItemPlaintextV2): AutofillSaveFormDraftItem {
  return {
    itemId: item.itemId,
    vaultId: item.vaultId,
    title: item.title,
    categoryId: item.categoryId,
    createdAtMs: item.createdAtMs,
    updatedAtMs: item.updatedAtMs,
    schemaVersion: item.schemaVersion,
    sections: item.sections,
    fields: item.fields,
    ...(item.tags ? { tags: item.tags } : {}),
    ...(item.faviconId ? { faviconId: item.faviconId } : {}),
    ...(item.faviconSource ? { faviconSource: item.faviconSource } : {}),
    ...(item.linkedAccountItemId ? { linkedAccountItemId: item.linkedAccountItemId } : {}),
  };
}

function collectWebsiteUrlsFromSections(sections: readonly KeyFormEditorSection[]): string[] {
  const websitesSection = sections.find((section) => section.id === "websites");
  if (!websitesSection) {
    return [];
  }
  return websitesSection.fields
    .filter((field) => field.type === "url" && typeof field.value === "string")
    .map((field) => (typeof field.value === "string" ? field.value.trim() : ""))
    .filter(Boolean);
}

function applySaveChromeShadows(
  scrollRoot: HTMLElement | null,
  edges: { fromTop: boolean; fromBottom: boolean },
): void {
  const panel = scrollRoot?.closest(".panel-save-form");
  if (!(panel instanceof HTMLElement)) {
    return;
  }
  const header = panel.querySelector(".save-header");
  const footer = panel.querySelector(".save-actions");
  if (header instanceof HTMLElement) {
    header.toggleAttribute("data-scroll-shadow", edges.fromTop);
  }
  if (footer instanceof HTMLElement) {
    footer.toggleAttribute("data-scroll-shadow", edges.fromBottom);
  }
}

export const SavePromptKeyForm = forwardRef<SavePromptKeyFormHandle, SavePromptKeyFormProps>(
  function SavePromptKeyForm(
    {
      query,
      existingItemId,
      locale,
      iconUrl,
      getVaultId,
      portalContainer,
      onPathHostReady,
      onScrollBody,
      onSaved,
      onLocked,
    },
    ref,
  ) {
    const keyFormMessages = useMemo(() => createKeyFormEditorMessages(locale), [locale]);
    const fieldTypes = useMemo(
      () =>
        filterKeyFieldTypesForFilesEnabled(createLocalizedKeyFieldTypes(locale), false).filter(
          // Item/"Запись" picker lives in web; SavePrompt uses SavePromptSignInWithField.
          (type) => type.id !== "item",
        ),
      [locale],
    );

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [kind, setKind] = useState<"create" | "update">(query.kind);
    const [recordName, setRecordName] = useState(query.title);
    const [baseItem, setBaseItem] = useState<ItemPlaintextV2 | null>(null);
    const [sections, setSections] = useState<KeyFormEditorSection[] | null>(null);
    const [showValidation, setShowValidation] = useState(false);
    const [saving, setSaving] = useState(false);
    const [previewIconUrl, setPreviewIconUrl] = useState<string | undefined>(iconUrl);
    const [iconLoading, setIconLoading] = useState(false);
    const [linkedAccountItemId, setLinkedAccountItemId] = useState(
      normalizeLinkedAccountItemId(query.linkedAccountItemId) ?? NO_LINKED_ACCOUNT_VALUE,
    );
    const [loginLinkTargets, setLoginLinkTargets] = useState<AutofillLoginLinkTarget[]>([]);

    const scrollAreaRef = useRef<HTMLDivElement>(null);
    const pathHostRef = useRef<HTMLDivElement>(null);
    const scrollEdges = useRadixScrollAreaScrollEdges(scrollAreaRef);
    const lastScrollTopRef = useRef(0);

    useEffect(() => {
      setPreviewIconUrl(iconUrl);
    }, [iconUrl]);

    const draftsRef = useRef<Partial<Record<"create" | "update", KeyFormModeSnapshot>>>({});
    const loadSeqRef = useRef(0);
    const latestRef = useRef({
      kind,
      baseItem,
      recordName,
      sections,
      linkedAccountItemId,
      loginLinkTargets,
    });
    latestRef.current = {
      kind,
      baseItem,
      recordName,
      sections,
      linkedAccountItemId,
      loginLinkTargets,
    };

    const loadDraft = useCallback(
      async (targetKind: "create" | "update", seq: number): Promise<void> => {
        setLoading(true);
        setError(null);
        try {
          const response = await browser.runtime.sendMessage({
            type: AUTOFILL_MSG.saveFormDraft,
            kind: targetKind,
            title: query.title,
            username: query.username,
            password: query.password,
            websiteUrl: query.websiteUrl,
            vaultId: targetKind === "create" ? getVaultId?.() || query.vaultId : undefined,
            itemId: targetKind === "update" ? (existingItemId ?? query.itemId) : undefined,
            linkedAccountItemId: query.linkedAccountItemId,
          });
          if (seq !== loadSeqRef.current) {
            return;
          }
          if (!response || response.status !== "ok") {
            setError(
              response?.status === "locked"
                ? t(locale, "extension.autofill.saveLocked")
                : t(locale, "extension.autofill.saveFormError"),
            );
            setLoading(false);
            if (response?.status === "locked") {
              onLocked();
            }
            return;
          }
          const item = draftToItem(response.item);
          const targets = Array.isArray(response.loginLinkTargets)
            ? response.loginLinkTargets
            : [];
          const existingLink =
            normalizeLinkedAccountItemId(item.linkedAccountItemId) ??
            normalizeLinkedAccountItemId(query.linkedAccountItemId);
          const preselected =
            existingLink ??
            preselectLinkedAccountItemId({
              providerHint: query.oauthProviderHint,
              candidates: targets,
              identifiedAccountHint: query.username,
            });
          setKind(response.kind);
          setBaseItem(item);
          setRecordName(item.title);
          // Linked account UI is SavePromptSignInWithField; drop injected item fields.
          setSections(
            itemPlaintextToKeyFormSections(item, keyFormMessages, { includeEmptyFields: true }).filter(
              (section) => section.id !== SIGN_IN_WITH_SECTION_ID,
            ),
          );
          setLinkedAccountItemId(preselected ?? NO_LINKED_ACCOUNT_VALUE);
          setLoginLinkTargets(targets);
          setLoading(false);
        } catch {
          if (seq === loadSeqRef.current) {
            setError(t(locale, "extension.autofill.saveFormError"));
            setLoading(false);
          }
        }
      },
      [existingItemId, getVaultId, keyFormMessages, locale, onLocked, query],
    );

    useEffect(() => {
      draftsRef.current = {};
      const seq = ++loadSeqRef.current;
      void loadDraft(query.kind, seq);
      return () => {
        loadSeqRef.current += 1;
      };
      // Reload only when the query itself changes, not when callbacks are recreated.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [query]);

    const switchKind = useCallback(
      (next: "create" | "update") => {
        const cur = latestRef.current;
        if (next === cur.kind) {
          return;
        }
        if (cur.baseItem && cur.sections) {
          draftsRef.current[cur.kind] = {
            baseItem: cur.baseItem,
            recordName: cur.recordName,
            sections: cur.sections,
            linkedAccountItemId: cur.linkedAccountItemId,
            loginLinkTargets: cur.loginLinkTargets,
          };
        }
        const seq = ++loadSeqRef.current;
        setKind(next);
        const saved = draftsRef.current[next];
        if (saved) {
          setBaseItem(saved.baseItem);
          setRecordName(saved.recordName);
          setSections(saved.sections);
          setLinkedAccountItemId(saved.linkedAccountItemId);
          setLoginLinkTargets(saved.loginLinkTargets);
          setError(null);
          setLoading(false);
          return;
        }
        setBaseItem(null);
        setSections(null);
        void loadDraft(next, seq);
      },
      [loadDraft],
    );

    const refreshFaviconFromUrls = useCallback(async (urls: readonly string[]) => {
      const websiteUrl = urls[0] || query.websiteUrl;
      if (!websiteUrl) {
        return;
      }
      setIconLoading(true);
      try {
        const result = await browser.runtime.sendMessage({
          type: AUTOFILL_MSG.siteIcon,
          websiteUrl,
          urls: urls.length > 0 ? [...urls] : undefined,
        });
        if (result?.status === "ok" && typeof result.iconUrl === "string") {
          setPreviewIconUrl(result.iconUrl);
        }
      } catch {
        /* keep previous icon */
      } finally {
        setIconLoading(false);
      }
    }, [query.websiteUrl]);

    const faviconTimerRef = useRef(0);
    const scheduleFaviconRefresh = useCallback(
      (urls: readonly string[]) => {
        window.clearTimeout(faviconTimerRef.current);
        faviconTimerRef.current = window.setTimeout(() => {
          void refreshFaviconFromUrls(urls.length > 0 ? urls : [query.websiteUrl]);
        }, 280);
      },
      [query.websiteUrl, refreshFaviconFromUrls],
    );

    useEffect(() => () => window.clearTimeout(faviconTimerRef.current), []);

    // Capture + decode happen in the background script; only the parsed TOTP params come back.
    const handleScanTotpQrFromPage = useCallback(
      () => requestTotpQrScanFromPage((message) => browser.runtime.sendMessage(message)),
      [],
    );

    const handleSectionsChange = useCallback(
      (next: KeyFormEditorSection[]) => {
        setSections(next);
        scheduleFaviconRefresh(collectWebsiteUrlsFromSections(next));
      },
      [scheduleFaviconRefresh],
    );

    const handleWebsiteUrlsBlur = useCallback(
      (nextSections: KeyFormEditorSection[]) => {
        window.clearTimeout(faviconTimerRef.current);
        const urls = collectWebsiteUrlsFromSections(nextSections);
        void refreshFaviconFromUrls(urls.length > 0 ? urls : [query.websiteUrl]);
      },
      [query.websiteUrl, refreshFaviconFromUrls],
    );

    const submit = useCallback(async (): Promise<boolean> => {
      if (!baseItem || !sections) {
        return false;
      }
      const title = recordName.trim() || baseItem.title || "Login";
      if (!title.trim()) {
        setShowValidation(true);
        return false;
      }
      setSaving(true);
      setError(null);
      try {
        const normalizedLink = normalizeLinkedAccountItemId(linkedAccountItemId);
        const built = keyFormSectionsToItemPlaintext({
          sections,
          itemId: baseItem.itemId,
          vaultId:
            kind === "create"
              ? getVaultId?.() || query.vaultId || baseItem.vaultId
              : baseItem.vaultId,
          title,
          categoryId: ITEM_CATEGORY_LOGIN,
          nowMs: Date.now(),
          tags: baseItem.tags,
          linkedAccountItemId: normalizedLink,
        });
        const item: ItemPlaintextV2 = {
          ...built,
          createdAtMs: baseItem.createdAtMs,
          updatedAtMs: Date.now(),
          ...(baseItem.faviconId ? { faviconId: baseItem.faviconId } : {}),
          ...(baseItem.faviconSource ? { faviconSource: baseItem.faviconSource } : {}),
        };
        const result = await browser.runtime.sendMessage({
          type: AUTOFILL_MSG.saveFormCommit,
          kind,
          item: itemToDraft(item),
        });
        if (result?.status === "ok") {
          onSaved();
          return true;
        }
        if (result?.status === "locked") {
          setError(t(locale, "extension.autofill.saveLocked"));
          onLocked();
          return false;
        }
        setError(t(locale, "extension.autofill.saveFormError"));
        return false;
      } catch {
        setError(t(locale, "extension.autofill.saveFormError"));
        return false;
      } finally {
        setSaving(false);
      }
    }, [
      baseItem,
      getVaultId,
      kind,
      linkedAccountItemId,
      locale,
      onLocked,
      onSaved,
      query.vaultId,
      recordName,
      sections,
    ]);

    useImperativeHandle(ref, () => ({ submit, switchKind }), [submit, switchKind]);

    useLayoutEffect(() => {
      applySaveChromeShadows(scrollAreaRef.current, scrollEdges);
    }, [scrollEdges]);

    // Recompute sticky chrome shadows after draft/form content replaces the spinner.
    useLayoutEffect(() => {
      const root = scrollAreaRef.current;
      if (!root) {
        return;
      }
      const viewport = getScrollAreaViewport(root);
      if (!viewport) {
        return;
      }
      applySaveChromeShadows(root, readPopupScrollEdges(viewport));
    }, [loading, sections]);

    useLayoutEffect(() => {
      if (pathHostRef.current) {
        onPathHostReady?.();
      }
    }, [loading, onPathHostReady, sections]);

    useEffect(() => {
      const root = scrollAreaRef.current;
      if (!root || !onScrollBody) {
        return;
      }
      const viewport = root.querySelector("[data-radix-scroll-area-viewport]");
      if (!(viewport instanceof HTMLElement)) {
        return;
      }
      lastScrollTopRef.current = viewport.scrollTop;
      const onScroll = () => {
        if (viewport.scrollTop !== lastScrollTopRef.current) {
          lastScrollTopRef.current = viewport.scrollTop;
          onScrollBody();
        }
      };
      viewport.addEventListener("scroll", onScroll, { passive: true });
      return () => viewport.removeEventListener("scroll", onScroll);
    }, [onScrollBody]);

    useEffect(() => {
      return () => {
        applySaveChromeShadows(scrollAreaRef.current, { fromTop: false, fromBottom: false });
      };
    }, []);

    const recordNameInvalid = showValidation && !recordName.trim();

    return (
      <PortalContainerProvider container={portalContainer}>
        {/*
          ScrollArea must own max-height (not h-full). Parent .save-form-body only has
          max-height + overflow clip — percentage height never resolves, so the viewport
          grew with content and wheel-scroll stayed dead.
        */}
        <div className="okkey-tw relative w-full text-foreground" data-okkey-save-scroll-root="">
          <ScrollArea
            ref={scrollAreaRef}
            className="w-full max-h-[min(560px,calc(100vh-160px))]"
            data-okkey-save-scroll=""
          >
            <div className="flex flex-col gap-4 px-4 py-3">
              {loading ? (
                <div
                  className="flex min-h-[180px] flex-1 items-center justify-center py-8"
                  role="status"
                  aria-busy="true"
                  aria-label={t(locale, "extension.autofill.saveFormLoading")}
                >
                  <Spinner />
                </div>
              ) : error && !sections ? (
                <p className="py-2 text-sm text-destructive">{error}</p>
              ) : (
                <>
                  <div className="flex items-center gap-3">
                    <ItemRecordFavicon
                      categoryId={ITEM_CATEGORY_LOGIN}
                      title={recordName.trim() || undefined}
                      previewImageSrc={previewIconUrl}
                      previewLoading={iconLoading && !previewIconUrl}
                      size={32}
                      alt=""
                    />
                    <Input
                      value={recordName}
                      onChange={(event) => setRecordName(event.target.value)}
                      placeholder={t(locale, "extension.autofill.recordNamePlaceholder")}
                      className={cn(
                        "h-9 min-w-0 flex-1 text-base font-semibold leading-6",
                        recordNameInvalid &&
                          "border-destructive shadow-[0_0_0_2px_hsl(var(--destructive)_/_0.4)] focus-visible:ring-0",
                      )}
                      aria-invalid={recordNameInvalid || undefined}
                      disabled={saving}
                    />
                  </div>

                  <SavePromptSignInWithField
                    locale={locale}
                    value={linkedAccountItemId}
                    onValueChange={setLinkedAccountItemId}
                    targets={loginLinkTargets}
                    disabled={saving}
                  />

                  {sections ? (
                    <KeyFormEditor
                      key={baseItem?.itemId ?? "draft"}
                      mode="edit"
                      initialSections={sections}
                      addSectionLabel={t(locale, "extension.autofill.addSectionWithField")}
                      addFieldLabel={t(locale, "extension.autofill.addField")}
                      fieldTypes={fieldTypes}
                      messages={keyFormMessages}
                      countryLocale={locale}
                      onSectionsChange={handleSectionsChange}
                      onWebsiteUrlsBlur={handleWebsiteUrlsBlur}
                      showValidation={showValidation}
                      allowFileFields={false}
                      onScanTotpQrFromPage={handleScanTotpQrFromPage}
                    />
                  ) : null}

                  {error ? <p className="text-sm text-destructive">{error}</p> : null}
                </>
              )}

              {/* Gray breadcrumbs only — form sits on popup bg (web NewItemSaveLocationSection). */}
              <div className="overflow-hidden rounded-[10px] bg-secondary text-secondary-foreground">
                <div ref={pathHostRef} data-save-path />
              </div>
            </div>
          </ScrollArea>
        </div>
      </PortalContainerProvider>
    );
  },
);
