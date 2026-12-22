/**
 * Password monitoring card settings (Core).
 * Monitoring is granted on every catalog tier, including SaaS FREE and self-hosted FREE
 * without optional modules. Writes still follow the plan matrix so a custom plan override
 * can turn the feature off, and require the `settings.put` workspace permission.
 */
import {
  parseMonitoringCardSettingsPayload,
  type WorkspaceMonitoringCardSettings,
} from "@okkey/types";

import {
  workspacePlanFeatureWriteDecision,
  type PlanEntitlementRuntimeConfig,
  type WorkspacePlanEntitlementSource,
} from "../plan-entitlements.ts";
import type { QueryExecutor } from "../storage/postgres.ts";
import type { WorkspacesRepository } from "../storage/repositories.ts";
import {
  assertWorkspacePermission,
  WorkspacePermissionError,
} from "../workspace-roles/permissions.ts";
import type { MonitoringCardSettingsRepository } from "./repository.ts";

export class MonitoringServiceError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface MonitoringServiceDeps {
  repository: Pick<MonitoringCardSettingsRepository, "read" | "write">;
  workspaces: Pick<WorkspacesRepository, "findById" | "hasAccess">;
  db: QueryExecutor;
  config: PlanEntitlementRuntimeConfig;
}

export class MonitoringService {
  private readonly repository: MonitoringServiceDeps["repository"];
  private readonly workspaces: MonitoringServiceDeps["workspaces"];
  private readonly db: QueryExecutor;
  private readonly config: PlanEntitlementRuntimeConfig;

  constructor(deps: MonitoringServiceDeps) {
    this.repository = deps.repository;
    this.workspaces = deps.workspaces;
    this.db = deps.db;
    this.config = deps.config;
  }

  async getCardSettings(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceMonitoringCardSettings> {
    await this.requireMember(workspaceId, userId);
    return this.repository.read(workspaceId);
  }

  async updateCardSettings(
    workspaceId: string,
    userId: string,
    body: unknown,
  ): Promise<WorkspaceMonitoringCardSettings> {
    const parsed = parseMonitoringCardSettingsPayload(body);
    if (parsed === null || parsed === undefined) {
      throw new MonitoringServiceError(
        "INVALID_MONITORING_CARD_SETTINGS",
        400,
        "monitoring_card_settings is invalid",
      );
    }

    const workspace = await this.requireMember(workspaceId, userId);
    this.assertMonitoringPlan(workspace);
    try {
      await assertWorkspacePermission(this.db, workspaceId, userId, "settings", "put");
    } catch (error) {
      if (error instanceof WorkspacePermissionError) {
        throw new MonitoringServiceError(error.code, error.statusCode, error.message);
      }
      throw error;
    }

    await this.repository.write(workspaceId, parsed);
    return parsed;
  }

  private assertMonitoringPlan(workspace: WorkspacePlanEntitlementSource): void {
    const decision = workspacePlanFeatureWriteDecision(this.config, workspace, "monitoring");
    if (!decision.allowed) {
      throw new MonitoringServiceError(decision.code, decision.status, decision.message);
    }
  }

  private async requireMember(workspaceId: string, userId: string) {
    const workspace = await this.workspaces.findById(workspaceId);
    if (!workspace) {
      throw new MonitoringServiceError("WORKSPACE_NOT_FOUND", 404, "workspace not found");
    }
    const hasAccess = await this.workspaces.hasAccess(workspaceId, userId);
    if (!hasAccess) {
      throw new MonitoringServiceError("ACCESS_DENIED", 403, "access denied");
    }
    return workspace;
  }
}
