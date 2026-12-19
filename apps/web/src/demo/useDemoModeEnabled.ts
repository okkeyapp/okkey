import { usePublicDemoConfig } from "./usePublicDemoConfig";

/** True when `GET /public/demo` resolved to an enabled public demo. */
export function useDemoModeEnabled(): boolean {
  return usePublicDemoConfig().status === "enabled";
}
