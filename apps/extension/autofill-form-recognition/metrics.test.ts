import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { buildAgreement, isFormFullyRecognized, roleMetricsFromCounts } from "./src/metrics.ts";
import { predictRoleFromHints } from "./src/predict.ts";
import { buildMetricsReport } from "./src/evaluate.ts";
import { assertNotWorseThanBaseline } from "./src/threshold.ts";
import {
  listAnnotationPageIds,
  loadAllAnnotationPairs,
  validateAllAnnotations,
  validateAnnotation,
} from "./src/annotations.ts";
import { REPORTS_DIR } from "./src/paths.ts";
import { loadCorpusSites, pageIdForSite } from "./src/sites.ts";
import type { PageAnnotation } from "./src/types.ts";

describe("roleMetricsFromCounts", () => {
  it("returns no data when denominator is 0", () => {
    const m = roleMetricsFromCounts({ tp: 0, fp: 0, fn: 0 });
    expect(m.precision).toBe("no data");
    expect(m.recall).toBe("no data");
    expect(m.f1).toBe("no data");
  });

  it("computes precision recall f1", () => {
    const m = roleMetricsFromCounts({ tp: 1, fp: 1, fn: 0 });
    expect(m.precision).toBe(0.5);
    expect(m.recall).toBe(1);
    expect(m.f1).toBeCloseTo(2 / 3);
  });
});

describe("predictRoleFromHints (current classifier mapping)", () => {
  it("maps email to username and current-password to password", () => {
    expect(
      predictRoleFromHints({ type: "email", name: "email", autocomplete: "email" }),
    ).toBe("username");
    expect(
      predictRoleFromHints({
        type: "password",
        name: "password",
        autocomplete: "current-password",
      }),
    ).toBe("password");
  });

  it("maps new-password autocomplete to new-password", () => {
    expect(
      predictRoleFromHints({
        type: "password",
        name: "new-password",
        autocomplete: "new-password",
      }),
    ).toBe("new-password");
  });

  it("maps one-time-code to otp", () => {
    expect(
      predictRoleFromHints({
        type: "text",
        name: "otp",
        autocomplete: "one-time-code",
        inputMode: "numeric",
      }),
    ).toBe("otp");
  });
});

describe("agreement + full recognition", () => {
  const baseA: PageAnnotation = {
    schemaVersion: 1,
    pageId: "t",
    url: "fixture://t",
    lang: "EN",
    annotator: "A",
    status: "annotated",
    pageKind: "login",
    forms: [
      {
        formId: "form-1",
        selector: "form",
        fields: [
          {
            selector: "#u",
            role: "username",
            hints: { type: "text", id: "u", autocomplete: "username" },
          },
          {
            selector: "#p",
            role: "password",
            hints: { type: "password", id: "p", autocomplete: "current-password" },
          },
        ],
      },
    ],
  };

  it("excludes disagreements from the denominator", () => {
    const b: PageAnnotation = {
      ...baseA,
      annotator: "B",
      forms: [
        {
          formId: "form-1",
          selector: "form",
          fields: [
            {
              selector: "#u",
              role: "username",
              hints: { type: "text", id: "u", autocomplete: "username" },
            },
            {
              selector: "#p",
              role: "otp",
              hints: { type: "password", id: "p", autocomplete: "current-password" },
            },
          ],
        },
      ],
    };
    const agreement = buildAgreement(baseA, b);
    expect(agreement.forms).toHaveLength(0);
    expect(agreement.disagreements.length).toBeGreaterThan(0);
  });

  it("marks matching A/B form as fully recognized when classifier agrees", () => {
    const b: PageAnnotation = { ...baseA, annotator: "B" };
    const agreement = buildAgreement(baseA, b);
    expect(agreement.forms).toHaveLength(1);
    const predicted = new Map<string, "username" | "password" | "new-password" | "otp">([
      ["t::form-1::#u", "username"],
      ["t::form-1::#p", "password"],
    ]);
    expect(isFormFullyRecognized(agreement.forms[0]!, predicted)).toBe(true);
  });

  it("matches fields by form+role+name/type/autocomplete, not raw selector", () => {
    const b: PageAnnotation = {
      ...baseA,
      annotator: "B",
      forms: [
        {
          formId: "form-1",
          selector: "form",
          fields: [
            {
              selector: "#generated-user-99",
              role: "username",
              hints: { type: "text", id: "generated-user-99", autocomplete: "username" },
            },
            {
              selector: "#generated-pass-99",
              role: "password",
              hints: { type: "password", id: "generated-pass-99", autocomplete: "current-password" },
            },
          ],
        },
      ],
    };
    const agreement = buildAgreement(baseA, b);
    expect(agreement.disagreements).toEqual([]);
    expect(agreement.fields).toHaveLength(2);
    expect(agreement.forms).toHaveLength(1);
  });

  it("does not count unresolved:* B selectors as disagreements when roles align", () => {
    const b: PageAnnotation = {
      ...baseA,
      annotator: "B",
      forms: [
        {
          formId: "form-1",
          selector: "form",
          fields: [
            {
              selector: "unresolved:username",
              role: "username",
              hints: { type: "", labelText: "Email" },
            },
            {
              selector: "unresolved:password",
              role: "password",
              hints: { type: "", labelText: "Password" },
            },
          ],
        },
      ],
    };
    const agreement = buildAgreement(baseA, b);
    expect(agreement.disagreements.filter((d) => d.reason === "missing-in-A")).toEqual([]);
    expect(agreement.fields).toHaveLength(2);
    expect(agreement.forms).toHaveLength(1);
    expect(agreement.fields.map((f) => f.selector).sort()).toEqual(["#p", "#u"]);
  });
});

describe("committed corpus annotations + baseline gate", () => {
  it("validates all annotation files", () => {
    const result = validateAllAnnotations();
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("requires annotator A and B files for every corpus page", () => {
    const sites = loadCorpusSites();
    const expectedIds = new Set(sites.map((site) => pageIdForSite(site)));
    for (const pageId of listAnnotationPageIds()) {
      if (pageId.startsWith("fixture-")) {
        expectedIds.add(pageId);
      }
    }

    const pairs = loadAllAnnotationPairs();
    expect(pairs.length).toBeGreaterThanOrEqual(150);
    expect(pairs.length).toBeLessThanOrEqual(300);
    expect(pairs.map((pair) => pair.pageId).sort()).toEqual([...expectedIds].sort());

    for (const pair of pairs) {
      expect(pair.a, `missing annotator A for ${pair.pageId}`).toBeTruthy();
      expect(pair.b, `missing annotator B for ${pair.pageId}`).toBeTruthy();
      expect(pair.a!.annotator).toBe("A");
      expect(pair.b!.annotator).toBe("B");
      expect(pair.a!.status).not.toBe("empty");
      expect(validateAnnotation(pair.a!)).toEqual([]);
      expect(validateAnnotation(pair.b!)).toEqual([]);
      if (pair.pageId.startsWith("fixture-")) {
        // Fixtures keep dual labels for the CI smoke path.
        expect(pair.b!.status).toBe("annotated");
      } else {
        // Live sites: B is independently human-labeled (may be annotated/blocked/uncapturable/empty).
        expect(["annotated", "blocked", "uncapturable", "empty"]).toContain(pair.b!.status);
      }
    }
  });

  it("keeps a committed dual-annotator agreement report", () => {
    const agreementJson = path.join(REPORTS_DIR, "agreement.json");
    const agreementMd = path.join(REPORTS_DIR, "agreement.md");
    expect(existsSync(agreementJson)).toBe(true);
    expect(existsSync(agreementMd)).toBe(true);
    const report = JSON.parse(readFileSync(agreementJson, "utf8")) as {
      schemaVersion: number;
      corpusPages: number;
      summary: { fieldRoleDisagreements: number; annotatorBPendingHuman?: boolean };
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.corpusPages).toBe(loadAllAnnotationPairs().length);
    expect(typeof report.summary.fieldRoleDisagreements).toBe("number");
    expect(report.summary.annotatorBPendingHuman).toBe(false);
  });

  it("builds a report and equals itself under the threshold policy", () => {
    const report = buildMetricsReport();
    expect(report.schemaVersion).toBe(1);
    expect(report.runComposition.syntheticFixturePages).toBeGreaterThanOrEqual(4);
    // Live B is human-labeled; agreement pages include fixtures plus live A∩B.
    expect(report.runComposition.pagesWithAnnotatorB).toBeGreaterThanOrEqual(
      report.runComposition.syntheticFixturePages,
    );
    expect(report.overall.formRecognition.share).not.toBe("no data");
    const gate = assertNotWorseThanBaseline(report, report);
    expect(gate.ok).toBe(true);
  });
});
