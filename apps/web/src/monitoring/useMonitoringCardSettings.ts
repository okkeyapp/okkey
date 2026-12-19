import type { ApiClient } from "@okkey/api";
import type { WorkspaceMonitoringCardSettings } from "@okkey/types";
import { useCallback } from "react";

import { useAuthenticatedCoreClient } from "@/auth/AuthVaultContext";
import { fetchMonitoringCardSettings, saveMonitoringCardSettings } from "./monitoringCardSettingsClient";
import {
  readMonitoringCardSettingsEntry,
  replaceMonitoringCardSettingsEntry,
  useMonitoringCardSettingsResource,
  writeMonitoringCardSettingsCache,
  type CardSettingsEntry,
} from "./monitoringCardSettingsResource";

export type { CardSettingsEntry, CardSettingsStatus } from "./monitoringCardSettingsResource";

export function useMonitoringCardSettings(workspaceId: string, enabled: boolean): CardSettingsEntry {
  const core = useAuthenticatedCoreClient();
  const http = core?.getHttpClient() ?? null;
  const load = useCallback(
    (id: string) => {
      if (!http) {
        return Promise.reject(new Error("monitoring client unavailable"));
      }
      return fetchMonitoringCardSettings(http, id);
    },
    [http],
  );
  return useMonitoringCardSettingsResource(workspaceId, enabled && http !== null, http ? load : null);
}

/** Optimistic write: the cache shows `next` at once and rolls back when the request fails. */
export async function persistMonitoringCardSettings(
  http: ApiClient,
  workspaceId: string,
  next: WorkspaceMonitoringCardSettings,
): Promise<WorkspaceMonitoringCardSettings> {
  const previous = readMonitoringCardSettingsEntry(workspaceId);
  writeMonitoringCardSettingsCache(workspaceId, next);
  try {
    const saved = await saveMonitoringCardSettings(http, workspaceId, next);
    writeMonitoringCardSettingsCache(workspaceId, saved);
    return saved;
  } catch (error) {
    replaceMonitoringCardSettingsEntry(
      workspaceId,
      previous.status === "idle" ? { settings: previous.settings, status: "error" } : previous,
    );
    throw error;
  }
}
