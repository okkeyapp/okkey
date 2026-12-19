import type { ApiClient } from "@okkey/api";
import {
  workspaceMonitoringCardSettingsFromDto,
  workspaceMonitoringCardSettingsToDto,
  type WorkspaceMonitoringCardSettings,
  type WorkspaceMonitoringCardSettingsDto,
} from "@okkey/types";

export function monitoringCardSettingsPath(workspaceId: string): string {
  return `/workspaces/${encodeURIComponent(workspaceId)}/monitoring/card-settings`;
}

export async function fetchMonitoringCardSettings(
  http: ApiClient,
  workspaceId: string,
): Promise<WorkspaceMonitoringCardSettings> {
  const dto = await http.get<WorkspaceMonitoringCardSettingsDto>(monitoringCardSettingsPath(workspaceId));
  return workspaceMonitoringCardSettingsFromDto(dto);
}

export async function saveMonitoringCardSettings(
  http: ApiClient,
  workspaceId: string,
  settings: WorkspaceMonitoringCardSettings,
): Promise<WorkspaceMonitoringCardSettings> {
  const dto = await http.patch<WorkspaceMonitoringCardSettingsDto>(
    monitoringCardSettingsPath(workspaceId),
    workspaceMonitoringCardSettingsToDto(settings),
  );
  return workspaceMonitoringCardSettingsFromDto(dto);
}
