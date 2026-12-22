import { describe, expect, it } from "vitest";

import { ITEM_PLAINTEXT_SCHEMA_VERSION_V2 } from "@okkey/types";

import { buildBitwardenCsvExport } from "../src/exporters/bitwarden-exporter.js";
import { buildLoginCsvExport, type LoginCsvPreset } from "../src/exporters/login-csv-exporter.js";
import { buildOkkeyCsvExport } from "../src/exporters/okkey-exporter.js";
import { runExport } from "../src/exporters/registry.js";
import { OkkeyCsvImporter } from "../src/importers/okkey-csv-importer.js";
import { mapImportResultToOkkeyItems } from "../src/mappers/to-okkey-item.js";
import { runImport } from "../src/registry.js";
import { parseCsv } from "../src/utils/csv.js";
import {
  CSV_FORMULA_TRIGGERS,
  escapeCsvCell,
  neutralizeCsvFormula,
  startsWithCsvFormulaTrigger,
  toCsv,
  unescapeCsvFormula,
} from "../src/utils/csv-export.js";

function loginItem(overrides: {
  title?: string;
  username?: string;
  password?: string;
  url?: string;
  notes?: string;
}) {
  return {
    schemaVersion: ITEM_PLAINTEXT_SCHEMA_VERSION_V2,
    itemId: "item-formula",
    vaultId: "vault-1",
    title: overrides.title ?? "Safe Title",
    categoryId: "login",
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_100,
    sections: [
      { id: "credentials", title: "General", order: 0, isPreset: true },
      { id: "websites", title: "Websites", order: 1, isPreset: true },
    ],
    fields: [
      {
        id: "login",
        type: "text" as const,
        sectionId: "credentials",
        order: 0,
        label: "Login",
        value: { kind: "text" as const, text: overrides.username ?? "user@example.com" },
      },
      {
        id: "password",
        type: "password" as const,
        sectionId: "credentials",
        order: 1,
        label: "Password",
        value: { kind: "password" as const, password: overrides.password ?? "secret" },
      },
      {
        id: "website-1",
        type: "url" as const,
        sectionId: "websites",
        order: 0,
        label: "Website",
        value: { kind: "url" as const, url: overrides.url ?? "https://example.com" },
      },
      {
        id: "note",
        type: "note" as const,
        sectionId: "credentials",
        order: 2,
        label: "Notes",
        value: { kind: "note" as const, note: overrides.notes ?? "" },
      },
    ],
  };
}

function parseCsvRecords(text: string): Record<string, string>[] {
  const rows = parseCsv(text, { header: true });
  if (!Array.isArray(rows) || rows.length === 0 || Array.isArray(rows[0])) {
    throw new Error("expected headered CSV records");
  }
  return rows as Record<string, string>[];
}

describe("csv formula neutralization helper", () => {
  it.each([...CSV_FORMULA_TRIGGERS])("prefixes trigger %j", (trigger) => {
    const raw = `${trigger}CMD()`;
    expect(startsWithCsvFormulaTrigger(raw)).toBe(true);
    expect(neutralizeCsvFormula(raw)).toBe(`'${raw}`);
    expect(unescapeCsvFormula(neutralizeCsvFormula(raw))).toBe(raw);
  });

  it("leaves safe values unchanged", () => {
    for (const value of ["hello", "user@example.com", "5-4", " =spaced", ""]) {
      expect(neutralizeCsvFormula(value)).toBe(value);
      expect(unescapeCsvFormula(value)).toBe(value);
    }
  });

  it("prefixes negative numbers that start with -", () => {
    expect(neutralizeCsvFormula("-5")).toBe("'-5");
    expect(unescapeCsvFormula("'-5")).toBe("-5");
  });

  it("always quotes fields and doubles embedded quotes", () => {
    expect(escapeCsvCell("plain")).toBe('"plain"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("a,b")).toBe('"a,b"');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvCell("=1+1")).toBe('"\'=1+1"');
  });

  it("toCsv quotes every cell including headers", () => {
    const csv = toCsv(["name", "value"], [["=SUM(A1)", "ok,done"]]);
    expect(csv).toBe('"name","value"\n"\'=SUM(A1)","ok,done"\n');
  });

  it("documents that pre-existing quote+trigger loses one apostrophe on unescape", () => {
    // Rare vault values like "'=x": export does not double-escape; import strips one '.
    expect(unescapeCsvFormula("'=already")).toBe("=already");
  });
});

describe("CSV exporters neutralize formula-like values", () => {
  const formulaItem = loginItem({
    title: "=Title",
    username: "+user",
    password: "-5secret",
    url: "@https://evil.example",
    notes: "\tnote",
  });

  const loginPresets: LoginCsvPreset[] = [
    "chrome",
    "firefox",
    "safari",
    "lastpass",
    "nordpass",
    "roboform",
    "kaspersky",
    "yandex",
    "generic",
    "onepassword",
  ];

  it.each(loginPresets)("login preset %s prefixes formula triggers", (preset) => {
    const text = new TextDecoder().decode(
      buildLoginCsvExport([{ item: formulaItem, folderPath: null, favorite: false }], preset),
    );
    expect(text.startsWith('"')).toBe(true);
    // Firefox / Yandex omit the title column; all login presets include username/password/url.
    if (preset !== "firefox" && preset !== "yandex") {
      expect(text).toContain("'=Title");
    }
    expect(text).toContain("'+user");
    expect(text).toContain("'-5secret");
    expect(text).toContain("'@https://evil.example");
  });

  it("Bitwarden CSV prefixes formula triggers", async () => {
    const text = new TextDecoder().decode(
      await buildBitwardenCsvExport({
        items: [{ item: formulaItem, folderPath: "=Folder", favorite: true }],
      }),
    );
    const row = parseCsvRecords(text)[0]!;
    expect(row.name).toBe("'=Title");
    expect(row.login_username).toBe("'+user");
    expect(row.login_password).toBe("'-5secret");
    expect(row.folder).toBe("'=Folder");
  });

  it("Okkey CSV prefixes formula triggers in scalar columns", async () => {
    const text = new TextDecoder().decode(
      await buildOkkeyCsvExport({
        items: [{ item: formulaItem, folderPath: "=Folder", favorite: false }],
      }),
    );
    const row = parseCsvRecords(text)[0]!;
    expect(row.title).toBe("'=Title");
    expect(row.folder).toBe("'=Folder");
    // JSON columns start with { / [ so they are not formula-prefixed as whole cells.
    expect(row.item_json.startsWith("{") || row.item_json.startsWith("'{")).toBe(true);
  });

  it("runExport covers featured CSV format ids", async () => {
    const formatIds = [
      "okkeycsv",
      "onepasswordcsv",
      "bitwardencsv",
      "chromecsv",
      "edgecsv",
      "firefoxcsv",
      "safaricsv",
      "lastpasscsv",
      "nordpasscsv",
      "roboformcsv",
      "kasperskycsv",
      "yandexcsv",
      "genericcsv",
    ];
    for (const formatId of formatIds) {
      const result = await runExport({
        formatId,
        items: [{ item: formulaItem, folderPath: "Work", favorite: false }],
      });
      const text = new TextDecoder().decode(result.bytes);
      expect(text.startsWith('"'), formatId).toBe(true);
      if (formatId === "okkeycsv") {
        // Scalar title is neutralized; password lives inside JSON (cell starts with `{`).
        expect(text, formatId).toContain("'=Title");
        expect(text, formatId).toContain('""password"":""-5secret""');
        continue;
      }
      if (formatId !== "firefoxcsv" && formatId !== "yandexcsv") {
        expect(text, formatId).toContain("'=Title");
      }
      expect(text, formatId).toContain("'-5secret");
    }
  });
});

describe("Okkey CSV formula round-trip", () => {
  it("restores original formula-like field values after export → import", async () => {
    const item = loginItem({
      title: "=HYPERLINK(\"http://evil\")",
      username: "+alice",
      password: "-5",
      url: "@cmd",
      notes: "\rCR",
    });
    const bytes = await buildOkkeyCsvExport({
      items: [{ item, folderPath: "=Inbox", favorite: true }],
    });
    const text = new TextDecoder().decode(bytes);
    const result = await new OkkeyCsvImporter().parse(text);
    expect(result.success).toBe(true);

    const entry = result.nativeEntries[0];
    expect(entry?.item.title).toBe(item.title);
    expect(entry?.folderPath).toBe("=Inbox");
    expect(entry?.favorite).toBe(true);
    expect(entry?.item.fields.find((field) => field.id === "login")?.value).toEqual({
      kind: "text",
      text: "+alice",
    });
    expect(entry?.item.fields.find((field) => field.id === "password")?.value).toEqual({
      kind: "password",
      password: "-5",
    });
    expect(entry?.item.fields.find((field) => field.id === "website-1")?.value).toEqual({
      kind: "url",
      url: "@cmd",
    });
    expect(entry?.item.fields.find((field) => field.id === "note")?.value).toEqual({
      kind: "note",
      note: "\rCR",
    });

    const drafts = mapImportResultToOkkeyItems({ result, vaultId: "vault-new" });
    expect(drafts[0]?.item.title).toBe(item.title);
    expect(drafts[0]?.favorite).toBe(true);
    expect(drafts[0]?.item.fields.some((field) => field.value.kind === "password" && field.value.password === "-5")).toBe(
      true,
    );
  });

  it("runImport okkeycsv round-trips formula-like title", async () => {
    const item = loginItem({ title: "=1+1", password: "@pass" });
    const exported = await runExport({
      formatId: "okkeycsv",
      items: [{ item, folderPath: null, favorite: false }],
    });
    const result = await runImport("okkeycsv", new TextDecoder().decode(exported.bytes));
    expect(result.success).toBe(true);
    expect(result.nativeEntries[0]?.item.title).toBe("=1+1");
    expect(result.nativeEntries[0]?.item.fields.find((field) => field.id === "password")?.value).toEqual({
      kind: "password",
      password: "@pass",
    });
    const drafts = mapImportResultToOkkeyItems({ result, vaultId: "v" });
    expect(drafts[0]?.item.title).toBe("=1+1");
    expect(
      drafts[0]?.item.fields.some(
        (field) => field.value.kind === "password" && field.value.password === "@pass",
      ),
    ).toBe(true);
  });
});
