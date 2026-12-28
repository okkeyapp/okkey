/**
 * Helpers for save-login prompt URLs (capture-time login form vs post-redirect).
 */

export type SaveOfferFormKind = "login" | "register" | "unknown";

/** Page URL where credentials were typed (`origin + pathname`). */
export function captureFormPageUrl(loc: Pick<Location, "origin" | "pathname">): string {
  return `${loc.origin}${loc.pathname}`;
}

/**
 * Website URL stored on the Login item.
 * - register → site home (`origin/`)
 * - login / unknown → capture form URL (not the post-login redirect)
 */
export function websiteUrlForSaveOffer(
  captureUrl: string,
  formType: SaveOfferFormKind | string,
): string {
  try {
    const parsed = new URL(captureUrl);
    if (formType === "register") {
      return `${parsed.origin}/`;
    }
    return `${parsed.origin}${parsed.pathname}` || `${parsed.origin}/`;
  } catch {
    return captureUrl;
  }
}

/** Normalize for equality / pending-tab comparisons. */
export function normalizeSaveUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/$/, "") || "";
    return `${parsed.origin}${path}` || parsed.origin;
  } catch {
    return url.replace(/\/$/, "");
  }
}

export function saveUrlsEqual(a: string, b: string): boolean {
  return normalizeSaveUrl(a) === normalizeSaveUrl(b);
}

/**
 * Remembered URL of the page where a credential form interaction started.
 * Scoped by form root so an unrelated earlier form is never reused.
 */
export interface FormInteractionUrl {
  url: string;
  scope: unknown;
}

/**
 * Remember the form page URL for a credential field interaction (focus / input).
 * A new scope (different form) or a different URL starts a new interaction.
 */
export function rememberFormInteractionUrl(
  prev: FormInteractionUrl | null,
  scope: unknown,
  currentUrl: string,
): FormInteractionUrl {
  if (prev && prev.scope === scope) {
    // Same form, route changed (SPA): keep the URL from the start of the interaction.
    return prev;
  }
  if (prev && isDetachedScope(prev.scope)) {
    // The earlier form was removed from the DOM (SPA navigation / re-render after submit):
    // keep the URL recorded while that form was on the page.
    return prev;
  }
  return { url: currentUrl, scope };
}

/**
 * URL for a save/update offer: the remembered form page URL when it belongs to
 * the given form scope, otherwise the current location URL.
 */
export function resolveOfferCaptureUrl(
  remembered: FormInteractionUrl | null,
  scope: unknown,
  currentUrl: string,
): string {
  if (remembered?.url && (scope === undefined || remembered.scope === scope)) {
    return remembered.url;
  }
  if (remembered?.url && isDetachedScope(remembered.scope)) {
    return remembered.url;
  }
  return currentUrl;
}

/** True when the remembered form root is an element that is no longer in the document. */
function isDetachedScope(scope: unknown): boolean {
  if (!scope || typeof scope !== "object") {
    return false;
  }
  const node = scope as { nodeType?: unknown; isConnected?: unknown };
  return node.nodeType === 1 && node.isConnected === false;
}

/**
 * Hostname used to decide whether two saved URLs belong to the same site.
 * Exact hostname comparison (case-insensitive); "www." is NOT stripped, so
 * example.com and www.example.com count as different hosts.
 */
export function saveUrlHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * True when `newUrl` should be added as an additional URL of an item with the
 * given existing URLs: no existing URL shares its hostname.
 */
export function shouldAddWebsiteUrl(existingUrls: readonly string[], newUrl: string): boolean {
  const trimmed = newUrl.trim();
  if (!trimmed) {
    return false;
  }
  if (existingUrls.length === 0) {
    return true;
  }
  const host = saveUrlHostname(trimmed);
  if (!host) {
    return !existingUrls.some((existing) => saveUrlsEqual(existing, trimmed));
  }
  return !existingUrls.some((existing) => saveUrlHostname(existing) === host);
}

interface UrlFieldLike {
  id: string;
  type: string;
  sectionId: string;
  order: number;
  label?: string;
  value: { kind: string; url?: string; urlAutofillScope?: string };
}

/**
 * Add `websiteUrl` as a new url field when its hostname is not yet saved.
 * Existing non-empty URL fields are never modified. An empty url field
 * (e.g. the preset one on a new item) is filled instead of appending.
 */
export function addWebsiteUrlToFields<T extends UrlFieldLike>(fields: T[], websiteUrl: string): T[] {
  const existing = fields
    .filter((f) => f.type === "url" && f.value.kind === "url" && f.value.url?.trim())
    .map((f) => (f.value.url as string).trim());
  if (!shouldAddWebsiteUrl(existing, websiteUrl)) {
    return fields;
  }
  const url = websiteUrl.trim();
  const emptyIndex = fields.findIndex(
    (f) => f.type === "url" && f.value.kind === "url" && !f.value.url?.trim(),
  );
  if (emptyIndex >= 0) {
    return fields.map((f, i) =>
      i === emptyIndex
        ? ({
            ...f,
            value: { kind: "url", url, urlAutofillScope: f.value.urlAutofillScope || "entire-site" },
          } as unknown as T)
        : f,
    );
  }
  const urlFields = fields.filter((f) => f.type === "url");
  const template = urlFields[0];
  let n = urlFields.length + 1;
  while (fields.some((f) => f.id === `website-${n}`)) {
    n += 1;
  }
  const added = {
    id: `website-${n}`,
    type: "url",
    sectionId: template?.sectionId ?? "websites",
    order: urlFields.reduce((max, f) => Math.max(max, f.order), -1) + 1,
    ...(template?.label ? { label: template.label } : {}),
    value: { kind: "url", url, urlAutofillScope: "entire-site" },
  } as unknown as T;
  return [...fields, added];
}
