import { parseCsv } from "../utils/csv.js";
import { escapeCsvCell, unescapeCsvFormula } from "../utils/csv-export.js";
import {
  createEmptyOkkeyBundle,
  normalizeFolderPath,
  populateImportResultFromOkkeyBundle,
  type OkkeyJsonImporterOptions,
} from "./okkey-json-importer.js";
import type { OkkeyExportBundleV1, OkkeyExportItemV1 } from "../types/okkey-export.js";
import { ImportResult } from "../types/import-result.js";
import { normalizeItemPlaintextV2, ITEM_PLAINTEXT_SCHEMA_VERSION_V2 } from "@okkey/types";
import type { Importer } from "./importer.js";

const CSV_HEADERS = [
  "folder",
  "favorite",
  "categoryId",
  "title",
  "tags",
  "sections_json",
  "fields_json",
  "createdAtMs",
  "updatedAtMs",
  "archived",
  "item_json",
  "favicon_json",
] as const;

export class OkkeyCsvImporter implements Importer {
  constructor(_options: OkkeyJsonImporterOptions = {}) {
    void _options;
  }

  async parse(data: string): Promise<ImportResult> {
    const rows = parseCsv(data, { header: true });
    if (!Array.isArray(rows) || rows.length === 0 || Array.isArray(rows[0])) {
      const result = new ImportResult();
      result.success = false;
      result.errorMessage = "Invalid Okkey CSV export";
      return result;
    }

    const bundle = createEmptyOkkeyBundle();
    const folderPaths = new Set<string>();

    for (const row of rows as Record<string, string>[]) {
      const entry = rowToExportItem(unescapeOkkeyCsvRow(row));
      if (!entry) {
        continue;
      }
      if (entry.folderPath) {
        folderPaths.add(entry.folderPath);
      }
      bundle.items.push(entry);
    }

    bundle.folders = [...folderPaths].sort().map((path) => ({ path }));
    return populateImportResultFromOkkeyBundle(bundle);
  }
}

function rowToExportItem(row: Record<string, string>): OkkeyExportItemV1 | null {
  const favicon = parseFaviconJson(row.favicon_json);

  if (row.item_json?.trim()) {
    try {
      const parsed = JSON.parse(row.item_json) as unknown;
      const item = normalizeItemPlaintextV2(parsed);
      if (!item) {
        return null;
      }
      return {
        item,
        folderPath: normalizeFolderPath(row.folder ?? "") || null,
        favorite: parseBool(row.favorite),
        ...(favicon ? { favicon } : {}),
      };
    } catch {
      return null;
    }
  }

  const title = (row.title ?? "").trim();
  const categoryId = (row.categoryId ?? "").trim();
  if (!title || !categoryId) {
    return null;
  }

  let sections = [];
  let fields = [];
  try {
    sections = row.sections_json ? (JSON.parse(row.sections_json) as unknown[]) : [];
    fields = row.fields_json ? (JSON.parse(row.fields_json) as unknown[]) : [];
  } catch {
    return null;
  }

  const createdAtMs = Number(row.createdAtMs) || Date.now();
  const parsedUpdatedAtMs = Number(row.updatedAtMs);
  const updatedAtMs = Number.isFinite(parsedUpdatedAtMs) && parsedUpdatedAtMs > 0
    ? Math.max(parsedUpdatedAtMs, createdAtMs)
    : createdAtMs;
  const tags = (row.tags ?? "")
    .split("|")
    .map((tag) => tag.trim())
    .filter(Boolean);

  const rawItem = {
    schemaVersion: ITEM_PLAINTEXT_SCHEMA_VERSION_V2,
    itemId: "import-temp",
    vaultId: "import-temp",
    title,
    categoryId,
    createdAtMs,
    updatedAtMs,
    archived: parseBool(row.archived) || undefined,
    sections,
    fields,
    ...(tags.length > 0 ? { tags } : {}),
  };
  const item = normalizeItemPlaintextV2(rawItem);
  if (!item) {
    return null;
  }
  return {
    item,
    folderPath: normalizeFolderPath(row.folder ?? "") || null,
    favorite: parseBool(row.favorite),
    ...(favicon ? { favicon } : {}),
  };
}

function parseFaviconJson(raw: string | undefined): OkkeyExportItemV1["favicon"] {
  if (!raw?.trim()) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    const fileName = typeof record.fileName === "string" ? record.fileName.trim() : "";
    const dataBase64 =
      typeof record.dataBase64 === "string" && record.dataBase64.trim()
        ? record.dataBase64.trim()
        : undefined;
    if (!fileName || !dataBase64) {
      return undefined;
    }
    const source =
      record.source === "manual" || record.source === "website" ? record.source : undefined;
    return {
      fileName,
      dataBase64,
      ...(source ? { source } : {}),
    };
  } catch {
    return undefined;
  }
}

function parseBool(value: string | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function serializeOkkeyCsv(bundle: OkkeyExportBundleV1): string {
  const lines = [CSV_HEADERS.map((header) => escapeCsvCell(header)).join(",")];
  for (const entry of bundle.items) {
    const tags = (entry.item.tags ?? []).join("|");
    const cells = [
      entry.folderPath ?? "",
      entry.favorite ? "true" : "false",
      entry.item.categoryId,
      entry.item.title,
      tags,
      JSON.stringify(entry.item.sections),
      JSON.stringify(entry.item.fields),
      String(entry.item.createdAtMs),
      String(entry.item.updatedAtMs),
      entry.item.archived ? "true" : "false",
      JSON.stringify(entry.item),
      entry.favicon ? JSON.stringify(entry.favicon) : "",
    ];
    lines.push(cells.map((cell) => escapeCsvCell(cell)).join(","));
  }
  return `${lines.join("\n")}\n`;
}

/** Strip export-time formula neutralization from every Okkey CSV cell. */
function unescapeOkkeyCsvRow(row: Record<string, string>): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(row)) {
    next[key] = unescapeCsvFormula(value ?? "");
  }
  return next;
}
