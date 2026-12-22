const KEY_FIELD_COUNTRY_CODES =
  "AD,AE,AF,AG,AI,AL,AM,AO,AQ,AR,AS,AT,AU,AW,AX,AZ,BA,BB,BD,BE,BF,BG,BH,BI,BJ,BL,BM,BN,BO,BQ,BR,BS,BT,BV,BW,BY,BZ,CA,CC,CD,CF,CG,CH,CI,CK,CL,CM,CN,CO,CR,CU,CV,CW,CX,CY,CZ,DE,DJ,DK,DM,DO,DZ,EC,EE,EG,EH,ER,ES,ET,FI,FJ,FK,FM,FO,FR,GA,GB,GD,GE,GF,GG,GH,GI,GL,GM,GN,GP,GQ,GR,GS,GT,GU,GW,GY,HK,HM,HN,HR,HT,HU,ID,IE,IL,IM,IN,IO,IQ,IR,IS,IT,JE,JM,JO,JP,KE,KG,KH,KI,KM,KN,KP,KR,KW,KY,KZ,LA,LB,LC,LI,LK,LR,LS,LT,LU,LV,LY,MA,MC,MD,ME,MF,MG,MH,MK,ML,MM,MN,MO,MP,MQ,MR,MS,MT,MU,MV,MW,MX,MY,MZ,NA,NC,NE,NF,NG,NI,NL,NO,NP,NR,NU,NZ,OM,PA,PE,PF,PG,PH,PK,PL,PM,PN,PR,PS,PT,PW,PY,QA,RE,RO,RS,RU,RW,SA,SB,SC,SD,SE,SG,SH,SI,SJ,SK,SL,SM,SN,SO,SR,SS,ST,SV,SX,SY,SZ,TC,TD,TF,TG,TH,TJ,TK,TL,TM,TN,TO,TR,TT,TV,TW,TZ,UA,UG,UM,US,UY,UZ,VA,VC,VE,VG,VI,VN,VU,WF,WS,YE,YT,ZA,ZM,ZW".split(
    ",",
  );

const COUNTRY_CODE_SET = new Set(KEY_FIELD_COUNTRY_CODES);

const DEFAULT_COUNTRY_LOCALE = "en";

/** Extra free-text aliases vault users type into passport issuing-country. */
const COUNTRY_NAME_ALIASES: Record<string, string> = {
  russia: "RU",
  российскаяфедерация: "RU",
  россия: "RU",
  рф: "RU",
  usa: "US",
  "unitedstates": "US",
  "unitedstatesofamerica": "US",
  сша: "US",
  uk: "GB",
  "unitedkingdom": "GB",
  "greatbritain": "GB",
  великобритания: "GB",
  germany: "DE",
  deutschland: "DE",
  германия: "DE",
  france: "FR",
  франция: "FR",
  spain: "ES",
  испания: "ES",
  italy: "IT",
  италия: "IT",
  china: "CN",
  китай: "CN",
  japan: "JP",
  япония: "JP",
  kazakhstan: "KZ",
  казахстан: "KZ",
  belarus: "BY",
  беларусь: "BY",
  белоруссия: "BY",
  ukraine: "UA",
  украина: "UA",
};

export type KeyFieldCountryOption = {
  code: string;
  name: string;
};

function createCountryDisplayNames(locale: string): Intl.DisplayNames {
  try {
    return new Intl.DisplayNames([locale], { type: "region" });
  } catch {
    return new Intl.DisplayNames([DEFAULT_COUNTRY_LOCALE], { type: "region" });
  }
}

function normalizeCountryLookupKey(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[.'’`]/g, "")
    .replace(/\s+/g, "");
}

function displayNameOfCode(code: string, locale: string): string | null {
  try {
    return createCountryDisplayNames(locale).of(code) ?? null;
  } catch {
    // Intl.DisplayNames.of throws RangeError for non-region codes / free text.
    return null;
  }
}

/** Localized country list — same Intl.DisplayNames(region) source as settings region of residence. */
export function getKeyFieldCountries(locale: string = DEFAULT_COUNTRY_LOCALE): KeyFieldCountryOption[] {
  const displayNames = createCountryDisplayNames(locale);
  return KEY_FIELD_COUNTRY_CODES.map((code) => ({
    code,
    name: (() => {
      try {
        return displayNames.of(code) ?? code;
      } catch {
        return code;
      }
    })(),
  })).sort((left, right) => left.name.localeCompare(right.name, locale));
}

/**
 * Resolve a free-text country name or ISO code to an ISO 3166-1 alpha-2 code.
 * Never throws — unknown values return null.
 */
export function resolveKeyFieldCountryCode(
  input: string,
  locale: string = DEFAULT_COUNTRY_LOCALE,
): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }
  const upper = trimmed.toUpperCase();
  if (/^[A-Z]{2}$/.test(upper) && COUNTRY_CODE_SET.has(upper)) {
    return upper;
  }

  const alias = COUNTRY_NAME_ALIASES[normalizeCountryLookupKey(trimmed)];
  if (alias) {
    return alias;
  }

  const locales = Array.from(
    new Set([locale, DEFAULT_COUNTRY_LOCALE, "ru", "en"].filter(Boolean)),
  );
  const needle = normalizeCountryLookupKey(trimmed);
  for (const loc of locales) {
    for (const code of KEY_FIELD_COUNTRY_CODES) {
      const name = displayNameOfCode(code, loc);
      if (name && normalizeCountryLookupKey(name) === needle) {
        return code;
      }
    }
  }
  return null;
}

/**
 * Localized display name for a country code or free-text country value.
 * Never throws — returns the original trimmed input when Intl cannot resolve it.
 */
export function getKeyFieldCountryName(code: string, locale: string = DEFAULT_COUNTRY_LOCALE): string {
  const trimmed = code.trim();
  if (!trimmed) {
    return "";
  }

  const resolved = resolveKeyFieldCountryCode(trimmed, locale) ?? trimmed.toUpperCase();
  if (/^[A-Z]{2}$/.test(resolved) && COUNTRY_CODE_SET.has(resolved)) {
    const named = displayNameOfCode(resolved, locale);
    if (named) {
      return named;
    }
  }

  // Free-text passport issuing country ("Russia") — keep as typed; never throw.
  return trimmed;
}

/**
 * Best fill value for a page country field: prefer a localized name that matches
 * a `<select>` option when available, else the resolved ISO code, else raw text.
 */
export function resolveCountryAutofillValue(
  input: string,
  locale: string = DEFAULT_COUNTRY_LOCALE,
  optionLabels?: readonly string[],
): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "";
  }
  const code = resolveKeyFieldCountryCode(trimmed, locale);
  const localized = code ? getKeyFieldCountryName(code, locale) : trimmed;
  if (optionLabels && optionLabels.length > 0) {
    const needle = normalizeCountryLookupKey(trimmed);
    const localizedNeedle = normalizeCountryLookupKey(localized);
    const codeNeedle = code ? code.toLowerCase() : "";
    for (const label of optionLabels) {
      const key = normalizeCountryLookupKey(label);
      if (
        key === needle ||
        key === localizedNeedle ||
        (codeNeedle && (key === codeNeedle || key.startsWith(`${codeNeedle}-`) || key.endsWith(`-${codeNeedle}`)))
      ) {
        return label;
      }
    }
  }
  return localized || trimmed;
}

/** English country list (legacy default). Prefer getKeyFieldCountries(locale). */
export const keyFieldCountries: readonly KeyFieldCountryOption[] = getKeyFieldCountries(DEFAULT_COUNTRY_LOCALE);
