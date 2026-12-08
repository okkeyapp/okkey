/**
 * Locale-aware copy for the autofill generator overlay.
 * Strings come from the shared web i18n catalogs (same keys as KeyFormPasswordGeneratorPanel).
 */

import {
  FALLBACK_LOCALE,
  formatWebMessage,
  getWebMessagePattern,
  isWebLocale,
  type WebLocale,
} from "@okkey/i18n";

export type PasswordStrengthLabelKey = "weak" | "fair" | "good" | "strong" | "excellent";

export type CrackTimeLabelKey =
  | "instantly"
  | "hours"
  | "days"
  | "months"
  | "years"
  | "decades"
  | "centuries"
  | "forever";

/** Resolve overlay locale the same way as the rest of the extension/web UI. */
export function resolveGeneratorOverlayLocale(locale: string): WebLocale {
  return isWebLocale(locale) ? locale : FALLBACK_LOCALE;
}

export type GeneratorOverlayStrings = {
  insert: string;
  cancel: string;
  regenerate: string;
  copy: string;
  copied: string;
  uppercase: string;
  lowercase: string;
  numbers: string;
  symbols: string;
  charactersTemplate: string;
  lengthRange: string;
  lengthAria: string;
  capitalize: string;
  includeNumber: string;
  strength: string;
  crackTime: string;
  strengthLabels: Record<PasswordStrengthLabelKey, string>;
  crackTimeLabels: Record<CrackTimeLabelKey, string>;
};

/** Simple `{name}` substitution — matches {@link formatKeyFormMessage} in vault-ui. */
export function formatGeneratorOverlayMessage(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}

export function generatorOverlayStrings(localeInput: string): GeneratorOverlayStrings {
  const locale = resolveGeneratorOverlayLocale(localeInput);
  const t = (key: string) => formatWebMessage(locale, key);
  return {
    insert: t("web.keyForm.passwordGenerator.insert"),
    cancel: t("web.keyForm.passwordGenerator.cancel"),
    regenerate: t("web.keyForm.passwordGenerator.regenerate"),
    copy: t("web.keyForm.copy"),
    copied: t("web.keyForm.copied"),
    uppercase: t("web.keyForm.passwordGenerator.uppercase"),
    lowercase: t("web.keyForm.passwordGenerator.lowercase"),
    numbers: t("web.keyForm.passwordGenerator.numbers"),
    symbols: t("web.keyForm.passwordGenerator.symbols"),
    charactersTemplate: getWebMessagePattern(locale, "web.keyForm.passwordGenerator.characters"),
    lengthRange: t("web.keyForm.passwordGenerator.lengthRange"),
    lengthAria: t("web.keyForm.passwordGenerator.lengthAria"),
    capitalize: t("web.tools.generator.username.capitalize"),
    includeNumber: t("web.tools.generator.username.includeNumber"),
    strength: t("web.keyForm.passwordGenerator.strength"),
    crackTime: t("web.keyForm.passwordGenerator.crackTime"),
    strengthLabels: {
      weak: t("web.keyForm.strength.weak"),
      fair: t("web.keyForm.strength.fair"),
      good: t("web.keyForm.strength.good"),
      strong: t("web.keyForm.strength.strong"),
      excellent: t("web.keyForm.strength.excellent"),
    },
    crackTimeLabels: {
      instantly: t("web.keyForm.crackTime.instantly"),
      hours: t("web.keyForm.crackTime.hours"),
      days: t("web.keyForm.crackTime.days"),
      months: t("web.keyForm.crackTime.months"),
      years: t("web.keyForm.crackTime.years"),
      decades: t("web.keyForm.crackTime.decades"),
      centuries: t("web.keyForm.crackTime.centuries"),
      forever: t("web.keyForm.crackTime.forever"),
    },
  };
}
