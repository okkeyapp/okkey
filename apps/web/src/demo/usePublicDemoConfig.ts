import { useEffect, useSyncExternalStore } from "react";

import {
  getPublicDemoConfigSnapshot,
  loadPublicDemoConfig,
  subscribePublicDemoConfig,
  type PublicDemoState,
} from "./publicDemoConfig";

/**
 * Shared public demo config for guest auth screens.
 * Triggers a single cached `GET /public/demo` probe on first use.
 */
export function usePublicDemoConfig(): PublicDemoState {
  const state = useSyncExternalStore(
    subscribePublicDemoConfig,
    getPublicDemoConfigSnapshot,
    getPublicDemoConfigSnapshot,
  );

  useEffect(() => {
    void loadPublicDemoConfig();
  }, []);

  return state;
}
