/**
 * CSV export helpers with spreadsheet formula neutralization.
 *
 * Spreadsheet apps (Excel, LibreOffice Calc, etc.) may treat cells whose
 * values start with `=`, `+`, `-`, `@`, tab, or carriage return as formulas.
 * Exporters neutralize those values by prefixing a single quote (`'`), and
 * always quote every field.
 *
 * Round-trip rule (Okkey CSV only):
 * - Export prefixes `'` when the raw value starts with a formula trigger.
 * - Import strips exactly one leading `'` when it is followed by a formula
 *   trigger character. Values that already started with `'=` (etc.) lose that
 *   leading apostrophe on Okkey CSV round-trip — rare for vault data.
 * - Third-party CSV formats keep the prefixed value for spreadsheet safety;
 *   importers of those products may retain the leading `'`.
 */

/** Characters that trigger formula evaluation when they start a cell value. */
export const CSV_FORMULA_TRIGGERS = ["=", "+", "-", "@", "\t", "\r"] as const;

const FORMULA_TRIGGER_SET = new Set<string>(CSV_FORMULA_TRIGGERS);

export function startsWithCsvFormulaTrigger(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  return FORMULA_TRIGGER_SET.has(value[0]!);
}

/**
 * Prefix a single quote when the value would be treated as a spreadsheet formula.
 * Does not add CSV quoting — use {@link escapeCsvCell} for full cell encoding.
 */
export function neutralizeCsvFormula(value: string): string {
  if (startsWithCsvFormulaTrigger(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Reverse {@link neutralizeCsvFormula} for Okkey CSV import.
 * Strips one leading `'` only when the next character is a formula trigger.
 */
export function unescapeCsvFormula(value: string): string {
  if (value.length >= 2 && value[0] === "'" && FORMULA_TRIGGER_SET.has(value[1]!)) {
    return value.slice(1);
  }
  return value;
}

/**
 * Encode one CSV cell: neutralize formula-like values, then always quote.
 */
export function escapeCsvCell(value: string): string {
  const neutralized = neutralizeCsvFormula(value ?? "");
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function toCsv(headers: string[], rows: string[][]): string {
  const lines = [headers.map((header) => escapeCsvCell(header)).join(",")];
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvCell(cell ?? "")).join(","));
  }
  return `${lines.join("\n")}\n`;
}
