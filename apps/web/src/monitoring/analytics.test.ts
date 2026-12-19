import {
  DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS,
  type ItemFieldV2,
  type ItemPlaintextV2,
} from "@okkey/types";
import { describe, expect, it } from "vitest";

import { computeMonitoringAnalytics, monitoringIssueItemIds, STALE_PASSWORD_AGE_MS } from "./analytics";
import { normalizeDomainForCatalog } from "./extractItemDomains";
import { itemsPathWithMonitoringFilter, monitoringFilterFromQuery } from "./itemLinks";
import { loadBaselineDomainCapabilitiesCatalog } from "./fetchDomainCapabilitiesCatalog";

const NOW = Date.UTC(2026, 11, 1);
const STRONG = "x7#Lq9!vR2@mZ4$wT8^k";

function loginItem(
  itemId: string,
  password: string,
  options: { vaultId?: string; updatedAtMs?: number; url?: string; totp?: string } = {},
): ItemPlaintextV2 {
  const fields: ItemFieldV2[] = [
    { id: "password", type: "password", value: { kind: "password", password } } as ItemFieldV2,
  ];
  if (options.url) {
    fields.push({ id: "url", type: "url", value: { kind: "url", url: options.url } } as ItemFieldV2);
  }
  if (options.totp) {
    fields.push({
      id: "totp",
      type: "totp",
      value: { kind: "totp", secretBase32: options.totp },
    } as ItemFieldV2);
  }
  return {
    itemId,
    vaultId: options.vaultId ?? "vault-1",
    categoryId: "login",
    fields,
    updatedAtMs: options.updatedAtMs ?? NOW,
    deleted: false,
    archived: false,
  } as unknown as ItemPlaintextV2;
}

describe("computeMonitoringAnalytics", () => {
  it("scores an empty vault as 100", () => {
    const report = computeMonitoringAnalytics([], { nowMs: NOW });
    expect(report.passwordCount).toBe(0);
    expect(report.score).toBe(100);
    expect(report.scoreLabelKey).toBe("excellent");
  });

  it("flags weak, reused, stale, and compromised passwords", () => {
    const items = [
      loginItem("a", "123456"),
      loginItem("b", "123456"),
      loginItem("c", STRONG, { updatedAtMs: NOW - STALE_PASSWORD_AGE_MS - 1 }),
      loginItem("d", `${STRONG}!`),
    ];
    const report = computeMonitoringAnalytics(items, { nowMs: NOW, compromisedItemIds: ["d", "zz"] });
    expect(report.passwordCount).toBe(4);
    expect(report.reusedItemIds.sort()).toEqual(["a", "b"]);
    expect(report.weakItemIds.sort()).toEqual(["a", "b"]);
    expect(report.staleItemIds).toEqual(["c"]);
    expect(report.compromisedItemIds).toEqual(["d"]);
    expect(report.score).toBeLessThan(90);
    expect(monitoringIssueItemIds(report, "reused")).toEqual(report.reusedItemIds);
    expect(monitoringIssueItemIds(report, "passkey-gap")).toEqual([]);
  });

  it("drops disabled cards from issue lists", () => {
    const items = [loginItem("a", "123456"), loginItem("b", "123456")];
    const report = computeMonitoringAnalytics(items, {
      nowMs: NOW,
      enabledCards: { ...DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS, reused: false, weak: false },
    });
    expect(report.reusedItemIds).toEqual([]);
    expect(report.weakItemIds).toEqual([]);
    expect(report.passwordCount).toBe(2);
  });

  it("scopes analysis to the selected vaults", () => {
    const items = [loginItem("a", STRONG, { vaultId: "personal" }), loginItem("b", "123456", { vaultId: "shared" })];
    const report = computeMonitoringAnalytics(items, { nowMs: NOW, vaultIds: new Set(["personal"]) });
    expect(report.analyzedItemIds).toEqual(["a"]);
    expect(report.weakItemIds).toEqual([]);
  });

  it("reports 2FA gaps from the catalog unless TOTP is configured", () => {
    const entries = {
      "example.com": { supports2FA: true, supportsPasskeys: false, sources: ["test"] },
    };
    const items = [
      loginItem("a", STRONG, { url: "https://login.example.com/path" }),
      loginItem("b", `${STRONG}1`, { url: "https://example.com", totp: "JBSWY3DPEHPK3PXP" }),
      loginItem("c", `${STRONG}2`, { url: "https://other.test" }),
    ];
    const report = computeMonitoringAnalytics(items, { nowMs: NOW, catalogEntries: entries });
    expect(report.twoFactorGapItemIds).toEqual(["a"]);
  });
});

describe("monitoring helpers", () => {
  it("normalizes hosts to the registrable domain used by the catalog", () => {
    expect(normalizeDomainForCatalog("https://www.Accounts.Google.com/x")).toBe("google.com");
    expect(normalizeDomainForCatalog("github.com:443")).toBe("github.com");
    expect(normalizeDomainForCatalog("")).toBe("");
  });

  it("keeps the /items filter query contract for Show links", () => {
    const href = itemsPathWithMonitoringFilter(new URLSearchParams("workspace=42&vault=v1"), "2fa-gap", {
      vaultKind: "personal",
    });
    const url = new URL(href, "http://localhost");
    expect(url.pathname).toBe("/items");
    expect(url.searchParams.get("filter")).toBe("2fa-gap");
    expect(url.searchParams.get("vaultKind")).toBe("personal");
    expect(url.searchParams.get("workspace")).toBe("42");
    expect(url.searchParams.get("vault")).toBeNull();
    expect(monitoringFilterFromQuery(" Weak ")).toBe("weak");
    expect(monitoringFilterFromQuery("favourites")).toBeNull();
    expect(monitoringFilterFromQuery(null)).toBeNull();
  });

  it("bundles a valid baseline domain catalog", () => {
    const catalog = loadBaselineDomainCapabilitiesCatalog();
    expect(catalog.version).not.toBe("baseline");
    expect(catalog.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(catalog.entries).length).toBeGreaterThan(100);
  });
});
