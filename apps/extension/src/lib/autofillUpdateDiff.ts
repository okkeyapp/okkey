import { saveUrlsEqual } from "./autofillSaveUrls.ts";

export type UpdateDiffKey = "login" | "password" | "url";

/** Case/whitespace-insensitive login compare; an empty captured login equals anything. */
export function loginsEffectivelyEqual(stored: string, captured: string): boolean {
  if (!captured.trim()) {
    return true;
  }
  return stored.trim().localeCompare(captured.trim(), undefined, { sensitivity: "accent" }) === 0;
}

/**
 * URL is unchanged when the record already matches the page by its own rules
 * (`recordMatchesPage`), or the stored URL equals the captured one.
 */
export function websiteUrlUnchanged(input: {
  itemUrl: string | null | undefined;
  websiteUrl: string;
  pageUrl: string;
  recordMatchesPage: boolean;
}): boolean {
  return (
    input.recordMatchesPage ||
    !input.itemUrl ||
    saveUrlsEqual(input.itemUrl, input.websiteUrl) ||
    saveUrlsEqual(input.itemUrl, input.pageUrl)
  );
}

/**
 * URL to store on update: keep the stored URL when the record already matches the page
 * by its own rules (never replace it with the login-step path); otherwise use the captured one.
 */
export function resolveUpdatedWebsiteUrl(input: {
  storedUrl: string | null | undefined;
  websiteUrl: string;
  recordMatchesPage: boolean;
}): string {
  const stored = input.storedUrl?.trim() ?? "";
  return input.recordMatchesPage && stored ? stored : input.websiteUrl;
}

/** Changed fields; empty array means nothing to update. */
export function diffLoginUpdate(input: {
  stored: { username: string; password: string } | null;
  username: string;
  password: string;
  itemUrl: string | null | undefined;
  websiteUrl: string;
  pageUrl: string;
  recordMatchesPage: boolean;
}): UpdateDiffKey[] {
  const changed: UpdateDiffKey[] = [];
  if (!input.stored || !loginsEffectivelyEqual(input.stored.username, input.username)) {
    changed.push("login");
  }
  if (!input.stored || input.stored.password !== input.password) {
    changed.push("password");
  }
  if (!websiteUrlUnchanged(input)) {
    changed.push("url");
  }
  return changed;
}
