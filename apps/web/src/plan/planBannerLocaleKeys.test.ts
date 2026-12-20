/**
 * TSK-624: every shipped web locale must carry Enterprise updates banner keys.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const webLocalesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/i18n/src/locales/web",
);

const REQUIRED_KEYS = [
  "web.plan.licenseExpiryBannerTitle",
  "web.plan.licenseExpiryBanner30",
  "web.plan.licenseExpiryBanner7",
  "web.plan.licenseExpiryBanner1",
  "web.plan.saasLicenseExpiryBannerTitle",
  "web.plan.saasLicenseExpiryBanner30",
  "web.plan.saasLicenseExpiryBanner7",
  "web.plan.saasLicenseExpiryBanner1",
  "web.plan.buildPastUpdatesUntilTitle",
  "web.plan.buildPastUpdatesUntilBody",
  "web.plan.buildPastUpdatesUntilLink",
  "web.plan.lapsedModulePrefix",
  "web.plan.lapsedModuleLink",
  "web.plan.lapsedSharedVaultNote",
  "web.plan.lapsedSharedVaultPrefix",
  "web.plan.lapsedGrowthPrefix",
  "web.plan.lapsedRenewLink",
] as const;

const EXPECTED_LOCALES = ["de", "en", "es", "fr", "nl", "pt-BR", "ru"] as const;

describe("web.plan banner locale coverage (TSK-624)", () => {
  const localeFiles = readdirSync(webLocalesDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => path.basename(name, ".json"))
    .sort();

  it("ships the expected locale set", () => {
    expect(localeFiles).toEqual([...EXPECTED_LOCALES]);
  });

  it.each([...EXPECTED_LOCALES])("%s has Enterprise updates + build-past keys", (locale) => {
    const bundle = JSON.parse(
      readFileSync(path.join(webLocalesDir, `${locale}.json`), "utf8"),
    ) as Record<string, string>;
    for (const key of REQUIRED_KEYS) {
      expect(bundle[key], key).toEqual(expect.any(String));
      expect(bundle[key]?.trim().length ?? 0, key).toBeGreaterThan(0);
    }
    expect(bundle["web.plan.buildPastUpdatesUntilBody"]).toContain("{date}");
    expect(bundle["web.plan.licenseExpiryBanner30"]).toContain("{date}");
    expect(bundle["web.plan.licenseExpiryBanner7"]).toContain("{date}");
    expect(bundle["web.plan.licenseExpiryBanner1"]).toContain("{date}");
    expect(bundle["web.plan.saasLicenseExpiryBanner30"]).toContain("{date}");
    expect(bundle["web.plan.saasLicenseExpiryBanner7"]).toContain("{date}");
    expect(bundle["web.plan.saasLicenseExpiryBanner1"]).toContain("{date}");
  });
});
