import type { IncomingMessage } from "node:http";
import { readFile } from "node:fs/promises";

import type { ApiConfig } from "../config.ts";
import { effectiveDeploymentMode } from "../deployment-mode.ts";
import { getHeader, HttpRequestError, json, readJsonBody, readJsonBodyLimited, type RouteHandler, rethrowIfRequestBodyTooLarge } from "../http.ts";
import { isSystemUpdateError } from "./errors.ts";
import { BUNDLE_MAX_APPLY_BODY_BYTES } from "./offline-bundle.ts";
import type { UpdateComponent } from "./package-format.ts";
import type { SystemUpdateService } from "./service.ts";
import { streamRequestBodyToTempFile } from "./stream-archive-upload.ts";

type ResolveUserId = (req: IncomingMessage) => Promise<string | null>;

export function registerSystemUpdateRoutes(
  route: (method: string, path: string, handler: RouteHandler) => void,
  config: Pick<ApiConfig, "deploymentMode">,
  service: SystemUpdateService,
  resolveUserId: ResolveUserId,
): void {
  route("GET", "/system/updates", async (ctx) => {
    if (hideInSaas(config, ctx)) {
      return;
    }
    const userId = await resolveUserId(ctx.req);
    if (!userId) {
      json(ctx.res, 401, errorBody("AUTH_REQUIRED", "auth required", ctx.requestId));
      return;
    }
    try {
      const status = await service.statusFor(userId);
      json(ctx.res, 200, status);
    } catch (error) {
      writeUpdateError(ctx, error);
    }
  });

  route("POST", "/system/updates/seen", async (ctx) => {
    if (hideInSaas(config, ctx)) {
      return;
    }
    const userId = await resolveUserId(ctx.req);
    if (!userId) {
      json(ctx.res, 401, errorBody("AUTH_REQUIRED", "auth required", ctx.requestId));
      return;
    }
    try {
      const body = await readJsonBody<{ component?: unknown; version?: unknown }>(ctx.req);
      const component = parseComponent(body.component);
      const version = typeof body.version === "string" ? body.version.trim() : "";
      if (!version || version.length > 80) {
        throw new HttpRequestError(400, "PACKAGE_INVALID", "version is required");
      }
      await service.markSeen(userId, component, version);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      writeUpdateError(ctx, error);
    }
  });

  route("POST", "/system/updates/dismiss", async (ctx) => {
    if (hideInSaas(config, ctx)) {
      return;
    }
    const userId = await resolveUserId(ctx.req);
    if (!userId) {
      json(ctx.res, 401, errorBody("AUTH_REQUIRED", "auth required", ctx.requestId));
      return;
    }
    try {
      const body = await readJsonBody<{ component?: unknown; version?: unknown }>(ctx.req);
      const component = parseComponent(body.component);
      const version = typeof body.version === "string" ? body.version.trim() : "";
      if (!version || version.length > 80) {
        throw new HttpRequestError(400, "PACKAGE_INVALID", "version is required");
      }
      await service.dismiss(userId, component, version);
      json(ctx.res, 200, { ok: true });
    } catch (error) {
      writeUpdateError(ctx, error);
    }
  });

  route("POST", "/system/updates/apply", async (ctx) => {
    if (hideInSaas(config, ctx)) {
      return;
    }
    const userId = await resolveUserId(ctx.req);
    if (!userId) {
      json(ctx.res, 401, errorBody("AUTH_REQUIRED", "auth required", ctx.requestId));
      return;
    }
    try {
      const body = await readJsonBodyLimited<{
        source?: unknown;
        component?: unknown;
        document?: unknown;
      }>(ctx.req, BUNDLE_MAX_APPLY_BODY_BYTES, {
        // Existing API contract for this route: oversized bodies answer 400 PACKAGE_TOO_LARGE.
        createTooLargeError: () =>
          new HttpRequestError(400, "PACKAGE_TOO_LARGE", "Request body exceeds the size limit"),
      });
      if (body.source !== "feed" && body.source !== "file") {
        throw new HttpRequestError(400, "PACKAGE_INVALID", "source must be feed or file");
      }
      const job = await service.apply(userId, {
        source: body.source,
        component: body.component === undefined ? undefined : parseComponent(body.component),
        document: body.document,
      });
      json(ctx.res, 202, { job });
    } catch (error) {
      writeUpdateError(ctx, error);
    }
  });

  /**
   * Stream a raw offline release zip (application/zip) to a temp file, then
   * forward it to the update agent. Body ceiling is the air-gap archive limit.
   */
  route("POST", "/system/updates/apply-archive", async (ctx) => {
    if (hideInSaas(config, ctx)) {
      return;
    }
    const userId = await resolveUserId(ctx.req);
    if (!userId) {
      json(ctx.res, 401, errorBody("AUTH_REQUIRED", "auth required", ctx.requestId));
      return;
    }
    let staged: Awaited<ReturnType<typeof streamRequestBodyToTempFile>> | null = null;
    try {
      assertArchiveContentType(getHeader(ctx.req, "content-type"));
      staged = await streamRequestBodyToTempFile(ctx.req);
      // Prefer path forwarding so the API does not hold the whole zip when the agent can stream it.
      // For small staged files used in tests, Buffer is fine either way.
      const archive =
        staged.byteLength <= 8_000_000
          ? await readFile(staged.path)
          : { path: staged.path };
      const job = await service.applyArchive(userId, archive);
      json(ctx.res, 202, { job });
    } catch (error) {
      writeUpdateError(ctx, error);
    } finally {
      if (staged) {
        await staged.cleanup();
      }
    }
  });

  route("GET", "/system/updates/jobs/:jobId", async (ctx) => {
    if (hideInSaas(config, ctx)) {
      return;
    }
    const userId = await resolveUserId(ctx.req);
    if (!userId) {
      json(ctx.res, 401, errorBody("AUTH_REQUIRED", "auth required", ctx.requestId));
      return;
    }
    if (!(await service.userCanApply(userId))) {
      json(ctx.res, 403, errorBody("NOT_ADMIN", "Only a workspace owner can read update jobs", ctx.requestId));
      return;
    }
    const jobId = ctx.params.jobId ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
      json(ctx.res, 400, errorBody("PACKAGE_INVALID", "job id is invalid", ctx.requestId));
      return;
    }
    try {
      const job = await service.job(jobId);
      if (!job) {
        json(ctx.res, 404, errorBody("NOT_FOUND", "Update job not found", ctx.requestId));
        return;
      }
      json(ctx.res, 200, { job });
    } catch (error) {
      writeUpdateError(ctx, error);
    }
  });
}

function assertArchiveContentType(contentType: string | undefined): void {
  const value = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    value === "application/zip" ||
    value === "application/octet-stream" ||
    value === "application/x-zip-compressed"
  ) {
    return;
  }
  throw new HttpRequestError(
    400,
    "PACKAGE_INVALID",
    "Offline archive upload requires Content-Type application/zip (or application/octet-stream)",
  );
}

function hideInSaas(
  config: Pick<ApiConfig, "deploymentMode">,
  ctx: Parameters<RouteHandler>[0],
): boolean {
  if (effectiveDeploymentMode(config) !== "saas") {
    return false;
  }
  json(ctx.res, 404, errorBody("NOT_FOUND", "Route not found", ctx.requestId));
  return true;
}

function parseComponent(value: unknown): UpdateComponent {
  if (value === "okkey" || value === "enterprise") {
    return value;
  }
  throw new HttpRequestError(400, "PACKAGE_INVALID", "component must be okkey or enterprise");
}

function writeUpdateError(ctx: Parameters<RouteHandler>[0], error: unknown): void {
  rethrowIfRequestBodyTooLarge(error);
  if (error instanceof HttpRequestError) {
    json(ctx.res, error.statusCode, errorBody(error.code, error.message, ctx.requestId));
    return;
  }
  if (isSystemUpdateError(error)) {
    json(ctx.res, error.statusCode, errorBody(error.code, error.message, ctx.requestId));
    return;
  }
  throw error;
}

function errorBody(error: string, message: string, requestId: string) {
  return { error, message, requestId };
}
