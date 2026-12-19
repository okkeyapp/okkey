import {
  workspaceMonitoringCardSettingsFromDto,
  workspaceMonitoringCardSettingsToDto,
  type WorkspaceMonitoringCardSettings,
  type WorkspaceMonitoringCardSettingsDto,
} from "@okkey/types";

import type { QueryExecutor } from "../storage/postgres.ts";

/**
 * Workspace monitoring card toggles stored in `workspaces.monitoring_card_settings`
 * (migration 0028). A missing workspace row reads as the all-true defaults.
 */
export class MonitoringCardSettingsRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async read(workspaceId: string): Promise<WorkspaceMonitoringCardSettings> {
    const rows = await this.db.query<{ monitoring_card_settings: unknown }>(
      `SELECT monitoring_card_settings FROM workspaces WHERE id = $1`,
      [workspaceId],
    );
    return workspaceMonitoringCardSettingsFromDto(asDto(rows[0]?.monitoring_card_settings));
  }

  async write(workspaceId: string, settings: WorkspaceMonitoringCardSettings): Promise<void> {
    const payload = JSON.stringify(workspaceMonitoringCardSettingsToDto(settings));
    await this.db.query(
      `UPDATE workspaces
          SET monitoring_card_settings = $2::jsonb,
              updated_at = now()
        WHERE id = $1`,
      [workspaceId, payload],
    );
  }
}

function asDto(value: unknown): Partial<WorkspaceMonitoringCardSettingsDto> | null | undefined {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Partial<WorkspaceMonitoringCardSettingsDto>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    return value as Partial<WorkspaceMonitoringCardSettingsDto>;
  }
  return null;
}
