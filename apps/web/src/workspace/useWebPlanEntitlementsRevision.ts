import { useSyncExternalStore } from "react";

import {
  getWebPlanEntitlementsRevision,
  subscribeWebPlanEntitlements,
} from "./planEntitlements";

/**
 * Re-render when the boot-time `/public/features` probe cache changes
 * (e.g. after a successful self-hosted license upload refreshes entitlements).
 */
export function useWebPlanEntitlementsRevision(): number {
  return useSyncExternalStore(
    subscribeWebPlanEntitlements,
    getWebPlanEntitlementsRevision,
    () => 0,
  );
}
