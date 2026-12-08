import { describe, expect, it } from "vitest";
import { APP_LOCALES, intlLocaleTag } from "@okkey/i18n";

import {
  formatLicenseRequestSentAt,
  licenseRequestSentAtIntlTag,
} from "./licenseRequestSentAtStorage";

describe("licenseRequestSentAtIntlTag", () => {
  it("keeps en-GB for English and uses intlLocaleTag for other app locales", () => {
    expect(licenseRequestSentAtIntlTag("en")).toBe("en-GB");
    for (const locale of APP_LOCALES) {
      if (locale === "en") {
        continue;
      }
      expect(licenseRequestSentAtIntlTag(locale)).toBe(intlLocaleTag(locale));
    }
  });

  it("falls back via intlLocaleTag for unknown locales", () => {
    expect(licenseRequestSentAtIntlTag("zz-unknown")).toBe(intlLocaleTag("zz-unknown"));
  });
});

describe("formatLicenseRequestSentAt", () => {
  const iso = "2026-03-15T14:30:00.000Z";

  it("formats a compact stamp for every app locale", () => {
    for (const locale of APP_LOCALES) {
      const formatted = formatLicenseRequestSentAt(iso, locale);
      expect(formatted.length).toBeGreaterThan(0);
      expect(formatted).not.toBe(iso);
    }
  });

  it("returns the raw input when the date is invalid", () => {
    expect(formatLicenseRequestSentAt("not-a-date", "de")).toBe("not-a-date");
  });
});
