import {
  DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS,
  type WorkspaceMonitoringCardSettings,
} from "@okkey/types";
import { useCallback, useEffect, useSyncExternalStore } from "react";

export type CardSettingsStatus = "idle" | "loading" | "ready" | "error";

export type CardSettingsEntry = {
  settings: WorkspaceMonitoringCardSettings;
  status: CardSettingsStatus;
};

const IDLE_ENTRY: CardSettingsEntry = {
  settings: DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS,
  status: "idle",
};

const cache = new Map<string, CardSettingsEntry>();
const listeners = new Set<() => void>();
const requestOwners = new Map<string, number>();
let requestSerial = 0;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readMonitoringCardSettingsEntry(workspaceId: string): CardSettingsEntry {
  return cache.get(workspaceId) ?? IDLE_ENTRY;
}

export function writeMonitoringCardSettingsCache(
  workspaceId: string,
  settings: WorkspaceMonitoringCardSettings,
): void {
  cache.set(workspaceId, { settings, status: "ready" });
  emit();
}

export function replaceMonitoringCardSettingsEntry(workspaceId: string, entry: CardSettingsEntry): void {
  cache.set(workspaceId, entry);
  emit();
}

export function resetMonitoringCardSettingsCacheForTests(): void {
  cache.clear();
  requestOwners.clear();
  requestSerial = 0;
  emit();
}

/**
 * Loads card settings into a module cache.
 * React StrictMode runs the effect, cleans it up, then runs it again. The
 * second run must start its own request even if the first already set
 * `loading`; otherwise a cancelled fetch never writes `ready` or `error`.
 */
export function useMonitoringCardSettingsResource(
  workspaceId: string,
  enabled: boolean,
  load: ((workspaceId: string) => Promise<WorkspaceMonitoringCardSettings>) | null,
): CardSettingsEntry {
  const getSnapshot = useCallback(() => readMonitoringCardSettingsEntry(workspaceId), [workspaceId]);
  const entry = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!enabled || !load || !workspaceId) {
      return;
    }
    const current = readMonitoringCardSettingsEntry(workspaceId);
    if (current.status === "ready") {
      return;
    }

    const requestId = ++requestSerial;
    requestOwners.set(workspaceId, requestId);
    if (current.status !== "loading") {
      cache.set(workspaceId, { settings: current.settings, status: "loading" });
      emit();
    }

    let active = true;
    const isCurrentRequest = () => active && requestOwners.get(workspaceId) === requestId;
    void load(workspaceId)
      .then((settings) => {
        if (!isCurrentRequest() || readMonitoringCardSettingsEntry(workspaceId).status === "ready") {
          return;
        }
        writeMonitoringCardSettingsCache(workspaceId, settings);
      })
      .catch(() => {
        if (!isCurrentRequest() || readMonitoringCardSettingsEntry(workspaceId).status === "ready") {
          return;
        }
        cache.set(workspaceId, {
          settings: readMonitoringCardSettingsEntry(workspaceId).settings,
          status: "error",
        });
        emit();
      });

    return () => {
      active = false;
      if (requestOwners.get(workspaceId) === requestId) {
        requestOwners.delete(workspaceId);
      }
    };
  }, [enabled, load, workspaceId]);

  return entry;
}
