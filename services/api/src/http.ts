import type { IncomingMessage, ServerResponse } from "node:http";
import { generateEntityId } from "./entity-id.ts";
import {
  findInvalidEntityIdPathParam,
  invalidEntityIdErrorCode,
  normalizeEntityIdPathParams,
} from "./http-params.ts";

export interface RequestContext {
  requestId: string;
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
}

export type Middleware = (
  ctx: RequestContext,
  next: () => Promise<void>,
) => Promise<void>;

export type RouteHandler = (ctx: RequestContext) => Promise<void>;

interface RouteRecord {
  method: string;
  pathPattern: string;
  handler: RouteHandler;
}

/** Typed request failure that maps to an HTTP response without crashing the process. */
export class HttpRequestError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "HttpRequestError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** Decode one URI path segment; invalid percent-encoding becomes a 400. */
export function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpRequestError(
      400,
      "BAD_REQUEST",
      "Invalid URI encoding in path",
    );
  }
}

export class HttpApp {
  private readonly middlewares: Middleware[] = [];
  private readonly routes: RouteRecord[] = [];

  use(middleware: Middleware): void {
    this.middlewares.push(middleware);
  }

  route(method: string, path: string, handler: RouteHandler): void {
    this.routes.push({
      method: method.toUpperCase(),
      pathPattern: path,
      handler,
    });
  }

  handler() {
    return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const ctx: RequestContext = {
        requestId: generateEntityId(),
        req,
        res,
        params: {},
      };

      try {
        await this.dispatch(ctx);
      } catch (error) {
        // Last-resort guard: never let a single request take down the process.
        respondWithRequestError(ctx, error);
      }
    };
  }

  private async dispatch(ctx: RequestContext): Promise<void> {
    const route = this.matchRoute(ctx.req.method, ctx.req.url);
    if (route) {
      ctx.params = route.params;
    }

    const chain = [...this.middlewares];
    chain.push(async (innerCtx) => {
      if (!route) {
        json(innerCtx.res, 404, {
          error: "NOT_FOUND",
          message: "Route not found",
          requestId: innerCtx.requestId,
        });
        return;
      }

      const invalidId = findInvalidEntityIdPathParam(innerCtx.params);
      if (invalidId) {
        json(innerCtx.res, 400, {
          error: invalidEntityIdErrorCode(invalidId.name),
          message: `${invalidId.name} must be a snowflake entity id`,
          requestId: innerCtx.requestId,
        });
        return;
      }
      // Pass trimmed entity ids to handlers so whitespace cannot bypass validation.
      innerCtx.params = normalizeEntityIdPathParams(innerCtx.params);

      await route.handler(innerCtx);
    });

    await this.runMiddlewares(ctx, chain, 0);
  }

  private matchRoute(method: string | undefined, url: string | undefined):
    | { handler: RouteHandler; params: Record<string, string> }
    | null {
    const normalizedMethod = (method ?? "GET").toUpperCase();
    const pathname = new URL(url ?? "/", "http://localhost").pathname;
    // Validate encoding for every path segment up front so bad input never
    // reaches route handlers and always yields a stable 400 for all routes.
    const pathSegments = pathname
      .split("/")
      .filter(Boolean)
      .map(decodePathSegment);

    for (const route of this.routes) {
      if (route.method !== normalizedMethod) {
        continue;
      }
      const params = matchPath(route.pathPattern, pathSegments);
      if (params) {
        return {
          handler: route.handler,
          params,
        };
      }
    }
    return null;
  }

  private async runMiddlewares(
    ctx: RequestContext,
    middlewares: Middleware[],
    index: number,
  ): Promise<void> {
    const middleware = middlewares[index];
    if (!middleware) {
      return;
    }

    await middleware(ctx, async () => {
      await this.runMiddlewares(ctx, middlewares, index + 1);
    });
  }
}

function matchPath(
  pattern: string,
  pathSegments: string[],
): Record<string, string> | null {
  const patternParts = pattern.split("/").filter(Boolean);
  if (patternParts.length !== pathSegments.length) {
    return null;
  }

  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i += 1) {
    const patternPart = patternParts[i];
    const pathPart = pathSegments[i];
    if (patternPart.startsWith(":")) {
      params[patternPart.slice(1)] = pathPart;
      continue;
    }
    if (patternPart !== pathPart) {
      return null;
    }
  }

  return params;
}

export function respondWithRequestError(
  ctx: RequestContext,
  error: unknown,
): void {
  if (ctx.res.writableEnded) {
    return;
  }

  if (error instanceof HttpRequestError) {
    if (isRequestBodyTooLargeError(error)) {
      closeConnectionAfterResponse(ctx);
    }
    json(ctx.res, error.statusCode, {
      error: error.code,
      message: error.message,
      requestId: ctx.requestId,
    });
    return;
  }

  json(ctx.res, 500, {
    error: "INTERNAL_SERVER_ERROR",
    message: "Internal server error",
    requestId: ctx.requestId,
  });
}

/** Grace period between flushing a 413 and dropping the connection that still carries unread body bytes. */
export const REQUEST_ABORT_GRACE_MS = 1000;

/**
 * After a 413 the unread remainder of the body is never consumed. Ask the client
 * to close the connection and drop the request only after the response was flushed
 * (plus a short grace period), so the 413 is delivered instead of a connection reset.
 */
function closeConnectionAfterResponse(ctx: RequestContext): void {
  if (ctx.res.headersSent) {
    return;
  }
  ctx.res.setHeader("Connection", "close");
  ctx.res.once?.("finish", () => {
    const timer = setTimeout(() => {
      ctx.req.destroy?.();
    }, REQUEST_ABORT_GRACE_MS);
    timer.unref();
  });
}

export function json(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  if (res.writableEnded) {
    return;
  }

  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

/** Default cap for JSON request bodies read via {@link readJsonBody}. */
export const DEFAULT_JSON_BODY_MAX_BYTES = 1024 * 1024;

/** Neutral error code returned with HTTP 413 when a request body exceeds its limit. */
export const REQUEST_BODY_TOO_LARGE_CODE = "PAYLOAD_TOO_LARGE";

export function createRequestBodyTooLargeError(): HttpRequestError {
  return new HttpRequestError(
    413,
    REQUEST_BODY_TOO_LARGE_CODE,
    "Request body exceeds the size limit",
  );
}

/** True when `error` signals that a request body exceeded its size limit (HTTP 413). */
export function isRequestBodyTooLargeError(error: unknown): error is HttpRequestError {
  return (
    error instanceof HttpRequestError &&
    error.statusCode === 413 &&
    error.code === REQUEST_BODY_TOO_LARGE_CODE
  );
}

/**
 * Call at the top of a `catch` block that otherwise maps body errors to 400
 * "invalid json" so the 413 still reaches the router / error handler.
 */
export function rethrowIfRequestBodyTooLarge(error: unknown): void {
  if (isRequestBodyTooLargeError(error)) {
    throw error;
  }
}

export interface BodyReadOptions {
  /** Error to throw when the body exceeds the limit. Defaults to HTTP 413 PAYLOAD_TOO_LARGE. */
  createTooLargeError?: () => HttpRequestError;
}

function declaredContentLength(req: IncomingMessage): number | undefined {
  const raw = req.headers?.["content-length"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    return undefined;
  }
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/** After aborting a read, a client reset must not surface as an unhandled stream error. */
function swallowLateStreamErrors(req: IncomingMessage): void {
  req.on?.("error", () => undefined);
}

/**
 * Buffer a request stream, failing as soon as the running byte total exceeds
 * `maxBytes` (or immediately when Content-Length already does).
 *
 * The stream iterator is deliberately NOT closed on abort: closing it would
 * destroy the request and its socket before the 413 response is flushed.
 * Nothing further is buffered; the router closes the connection after the
 * response is sent (see {@link respondWithRequestError}).
 */
export async function readRequestBodyBuffer(
  req: IncomingMessage,
  maxBytes: number,
  options: BodyReadOptions = {},
): Promise<Buffer> {
  const tooLarge = options.createTooLargeError ?? createRequestBodyTooLargeError;
  const declared = declaredContentLength(req);
  if (declared !== undefined && declared > maxBytes) {
    swallowLateStreamErrors(req);
    throw tooLarge();
  }

  const chunks: Buffer[] = [];
  let size = 0;
  const iterator = req[Symbol.asyncIterator]();
  for (;;) {
    const step = await iterator.next();
    if (step.done) {
      break;
    }
    const chunk: unknown = step.value;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array | string);
    size += buffer.length;
    if (size > maxBytes) {
      chunks.length = 0;
      swallowLateStreamErrors(req);
      throw tooLarge();
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, size);
}

/**
 * Read a raw binary body, rejecting with HTTP 413 PAYLOAD_TOO_LARGE once more than
 * `maxBytes` have been received (or Content-Length already exceeds it).
 * Honors the mocked `body` property used by tests, with the same limit.
 */
export async function readRawBodyLimited(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Uint8Array> {
  const mockedBody = (req as IncomingMessage & { body?: unknown }).body;
  if (mockedBody !== undefined) {
    let mocked: Uint8Array | null = null;
    if (typeof mockedBody === "string") {
      mocked = Uint8Array.from(Buffer.from(mockedBody));
    } else if (Buffer.isBuffer(mockedBody)) {
      mocked = Uint8Array.from(mockedBody);
    } else if (mockedBody instanceof Uint8Array) {
      mocked = mockedBody;
    }
    if (mocked) {
      if (mocked.byteLength > maxBytes) {
        throw createRequestBodyTooLargeError();
      }
      return mocked;
    }
  }
  return Uint8Array.from(await readRequestBodyBuffer(req, maxBytes));
}

export async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  return readJsonBodyLimited(req, DEFAULT_JSON_BODY_MAX_BYTES);
}

/**
 * Read a JSON body and reject with HTTP 413 PAYLOAD_TOO_LARGE when the raw byte
 * length exceeds `maxBytes` (default {@link DEFAULT_JSON_BODY_MAX_BYTES}).
 * Pass an explicit `maxBytes` for routes that legitimately accept larger JSON.
 */
export async function readJsonBodyLimited<T>(
  req: IncomingMessage,
  maxBytes: number = DEFAULT_JSON_BODY_MAX_BYTES,
  options: BodyReadOptions = {},
): Promise<T> {
  const tooLarge = options.createTooLargeError ?? createRequestBodyTooLargeError;
  const mockedBody = (req as IncomingMessage & { body?: unknown }).body;
  if (mockedBody !== undefined) {
    if (typeof mockedBody === "string") {
      if (Buffer.byteLength(mockedBody) > maxBytes) {
        throw tooLarge();
      }
      return JSON.parse(mockedBody) as T;
    }
    if (Buffer.byteLength(JSON.stringify(mockedBody) ?? "") > maxBytes) {
      throw tooLarge();
    }
    return mockedBody as T;
  }

  const body = await readRequestBodyBuffer(req, maxBytes, options);
  if (body.length === 0) {
    return {} as T;
  }
  return JSON.parse(body.toString("utf8")) as T;
}

export function getHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}
