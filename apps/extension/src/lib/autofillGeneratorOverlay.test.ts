import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { APP_LOCALES, FALLBACK_LOCALE, READY_WEB_LOCALES, type WebLocale } from "@okkey/i18n";

import {
  formatGeneratorOverlayMessage,
  generatorOverlayStrings,
  resolveGeneratorOverlayLocale,
} from "./autofillGeneratorOverlayI18n.ts";

describe("resolveGeneratorOverlayLocale", () => {
  it("accepts every APP_LOCALE / READY_WEB_LOCALE", () => {
    for (const locale of APP_LOCALES) {
      assert.equal(resolveGeneratorOverlayLocale(locale), locale);
    }
    for (const locale of READY_WEB_LOCALES) {
      assert.equal(resolveGeneratorOverlayLocale(locale), locale);
    }
  });

  it("falls back to en for unknown locales", () => {
    assert.equal(resolveGeneratorOverlayLocale("zz"), FALLBACK_LOCALE);
    assert.equal(resolveGeneratorOverlayLocale(""), FALLBACK_LOCALE);
    assert.equal(resolveGeneratorOverlayLocale("en-US"), FALLBACK_LOCALE);
    assert.equal(FALLBACK_LOCALE, "en");
  });
});

describe("generatorOverlayStrings", () => {
  const requiredKeys = [
    "insert",
    "cancel",
    "regenerate",
    "copy",
    "copied",
    "uppercase",
    "lowercase",
    "numbers",
    "symbols",
    "charactersTemplate",
    "lengthRange",
    "lengthAria",
    "capitalize",
    "includeNumber",
    "strength",
    "crackTime",
  ] as const;

  it("returns non-empty translated strings for each ready locale", () => {
    const byLocale = new Map<WebLocale, ReturnType<typeof generatorOverlayStrings>>();
    for (const locale of READY_WEB_LOCALES) {
      const strings = generatorOverlayStrings(locale);
      byLocale.set(locale, strings);
      for (const key of requiredKeys) {
        assert.equal(typeof strings[key], "string", `${locale}.${key}`);
        assert.ok(strings[key].length > 0, `${locale}.${key} empty`);
      }
      for (const label of Object.values(strings.strengthLabels)) {
        assert.ok(label.length > 0, `${locale} strength label empty`);
      }
      for (const label of Object.values(strings.crackTimeLabels)) {
        assert.ok(label.length > 0, `${locale} crack-time label empty`);
      }
      assert.match(
        formatGeneratorOverlayMessage(strings.charactersTemplate, { count: 16 }),
        /16/,
        `${locale} charactersTemplate should interpolate count`,
      );
    }

    const en = byLocale.get("en");
    assert.ok(en);
    for (const locale of READY_WEB_LOCALES) {
      if (locale === "en") {
        continue;
      }
      const strings = byLocale.get(locale);
      assert.ok(strings);
      assert.notEqual(strings.cancel, en.cancel, `${locale}.cancel should differ from en`);
      assert.notEqual(strings.insert, en.insert, `${locale}.insert should differ from en`);
    }
  });

  it("falls back to English strings for unknown locales", () => {
    const en = generatorOverlayStrings("en");
    const fallback = generatorOverlayStrings("not-a-locale");
    assert.deepEqual(fallback, en);
  });
});
