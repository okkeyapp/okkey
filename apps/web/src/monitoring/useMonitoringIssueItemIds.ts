import { useMemo } from "react";

import { monitoringIssueItemIds } from "./analytics";
import { monitoringFilterFromQuery } from "./itemLinks";
import { useDomainCapabilitiesCatalog } from "./useDomainCapabilitiesCatalog";
import { useMonitoringCardSettings } from "./useMonitoringCardSettings";
import { useMonitoringReport } from "./useMonitoringReport";

export type MonitoringIssueFilterInput = {
  workspaceId: string;
  /** Raw `filter` query value from `/items`. Non-monitoring values are ignored. */
  filter: string | null | undefined;
  /** Vault ids in the current items scope. Undefined means every accessible vault. */
  vaultIds?: ReadonlySet<string>;
};

/**
 * Item ids for a monitoring list filter on `/items`.
 * Returns undefined when the filter is not a monitoring filter.
 */
export function useMonitoringIssueItemIds(
  input: MonitoringIssueFilterInput,
): ReadonlySet<string> | undefined {
  const filter = monitoringFilterFromQuery(input.filter);
  const cards = useMonitoringCardSettings(input.workspaceId, filter !== null);
  const catalog = useDomainCapabilitiesCatalog(Boolean(filter && cards.settings.twoFactorGap));
  const report = useMonitoringReport({
    vaultIds: input.vaultIds,
    enabledCards: cards.settings,
    catalogEntries: catalog.catalog.entries,
    active: filter !== null,
  });

  return useMemo(() => {
    if (!filter) {
      return undefined;
    }
    return new Set(monitoringIssueItemIds(report.report, filter));
  }, [filter, report.report]);
}
