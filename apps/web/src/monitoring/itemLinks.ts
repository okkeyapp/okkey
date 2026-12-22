/**
 * `/items` query contract used by Monitoring “Show” links.
 * Values come from the Core route helpers so the items list filters the same URLs.
 */
import { isMonitoringItemsFilter, type MonitoringItemsFilter } from "../routes/paths";

export {
  FILTER_QUERY_COMPROMISED,
  FILTER_QUERY_MEDIUM,
  FILTER_QUERY_PASSKEY_GAP,
  FILTER_QUERY_REUSED,
  FILTER_QUERY_STALE,
  FILTER_QUERY_STRONG,
  FILTER_QUERY_TWO_FACTOR_GAP,
  FILTER_QUERY_WEAK,
  ITEMS_PATH as ITEMS_LIST_PATH,
  MONITORING_PATH,
  itemsPathAllWorkspaceMerged,
  itemsPathWithMonitoringFilter,
  type MonitoringItemsFilter,
} from "../routes/paths";

export function monitoringFilterFromQuery(raw: string | null | undefined): MonitoringItemsFilter | null {
  const value = raw?.trim().toLowerCase() ?? "";
  return isMonitoringItemsFilter(value) ? value : null;
}
