import { describe, expect, it } from "vitest";

import { okkeyWorkspaceShellNavItems } from "@okkey/ui";

import { MONITORING_PATH, mergePasswordMonitoringNavItem } from "./index";

describe("password monitoring nav", () => {
  it("inserts the monitoring row after capsules", () => {
    const items = okkeyWorkspaceShellNavItems(
      {
        items: "/items",
        capsules: "/capsules",
        tools: "/tools/generator",
        settings: "/settings/general",
      },
      {
        allItems: "All items",
        capsules: "Capsules",
        tools: "Tools",
        settings: "Settings",
      },
    );
    const merged = mergePasswordMonitoringNavItem(items, {
      ...items[0]!,
      id: "mon",
      to: MONITORING_PATH,
      label: "Monitoring",
    });
    expect(merged.map((item) => item.id)).toEqual(["all", "cap", "mon", "tools", "set"]);
    expect(merged.find((item) => item.id === "mon")?.to).toBe("/monitoring");
  });

  it("replaces a leftover monitoring row and appends when capsules are missing", () => {
    expect(
      mergePasswordMonitoringNavItem([{ id: "all" }, { id: "mon" }, { id: "tools" }], { id: "mon" }).map(
        (item) => item.id,
      ),
    ).toEqual(["all", "tools", "mon"]);
  });
});
