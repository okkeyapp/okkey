const ALLOWED_WEBSITE_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"]);

/**
 * Returns the absolute http(s) URL to open for a website field value,
 * or null when the value must not be opened.
 *
 * No scheme is prepended: values that are not absolute URLs are rejected.
 */
export function resolveOpenWebsiteUrl(value: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (!ALLOWED_WEBSITE_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }

  return value;
}
