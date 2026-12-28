import type { IncomingMessage } from "node:http";
import { workspaceMonitoringCardSettingsToDto } from "@okkey/types";

import { json, readJsonBody, rethrowIfRequestBodyTooLarge, type RouteHandler } from "../http.ts";
import { MonitoringService, MonitoringServiceError } from "./service.ts";

/** `GET/PUT/PATCH` path for workspace monitoring card settings. */
export const MONITORING_CARD_SETTINGS_PATH = "/workspaces/:workspaceId/monitoring/card-settings";

function errorPayload(code: string, message: string, requestId: string) {
  return { error: code, message, requestId };
}

export function createMonitoringCardSettingsGetRoute(
  service: MonitoringService,
  resolveUserId: (req: IncomingMessage) => Promise<string | null>,
): RouteHandler {
  return async (ctx) => {
    const userId = await resolveUserId(ctx.req);
    if (!userId) {
      json(ctx.res, 401, errorPayload("AUTH_REQUIRED", "auth required", ctx.requestId));
      return;
    }

    const workspaceId = ctx.params.workspaceId?.trim() ?? "";
    if (!workspaceId) {
      json(ctx.res, 400, errorPayload("INVALID_WORKSPACE_ID", "workspace id is required", ctx.requestId));
      return;
    }

    try {
      const settings = await service.getCardSettings(workspaceId, userId);
      json(ctx.res, 200, workspaceMonitoringCardSettingsToDto(settings));
    } catch (error) {
      handleError(ctx.requestId, ctx.res, error);
    }
  };
}

export function createMonitoringCardSettingsUpdateRoute(
  service: MonitoringService,
  resolveUserId: (req: IncomingMessage) => Promise<string | null>,
): RouteHandler {
  return async (ctx) => {
    const userId = await resolveUserId(ctx.req);
    if (!userId) {
      json(ctx.res, 401, errorPayload("AUTH_REQUIRED", "auth required", ctx.requestId));
      return;
    }

    const workspaceId = ctx.params.workspaceId?.trim() ?? "";
    if (!workspaceId) {
      json(ctx.res, 400, errorPayload("INVALID_WORKSPACE_ID", "workspace id is required", ctx.requestId));
      return;
    }

    let body: unknown;
    try {
      body = await readJsonBody<unknown>(ctx.req);
    } catch (error) {
      rethrowIfRequestBodyTooLarge(error);
      json(
        ctx.res,
        400,
        errorPayload("INVALID_MONITORING_CARD_SETTINGS", "monitoring_card_settings is invalid", ctx.requestId),
      );
      return;
    }

    try {
      const settings = await service.updateCardSettings(workspaceId, userId, body);
      json(ctx.res, 200, workspaceMonitoringCardSettingsToDto(settings));
    } catch (error) {
      handleError(ctx.requestId, ctx.res, error);
    }
  };
}

function handleError(
  requestId: string,
  res: Parameters<typeof json>[0],
  error: unknown,
): void {
  if (error instanceof MonitoringServiceError) {
    json(res, error.statusCode, errorPayload(error.code, error.message, requestId));
    return;
  }
  json(res, 500, errorPayload("INTERNAL_SERVER_ERROR", "internal server error", requestId));
}
