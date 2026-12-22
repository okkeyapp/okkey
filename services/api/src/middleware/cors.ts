import { DEVICE_APPROVAL_STATUS_HEADER } from "../device/approval-status.ts";
import { getHeader, type Middleware } from "../http.ts";

/** Loopback aliases treated as equivalent for CORS (same scheme + port only). */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/**
 * True when both origins are valid http(s) URLs that differ only by the
 * localhost ↔ 127.0.0.1 hostname alias (scheme and port must match).
 */
export function areLoopbackEquivalentOrigins(a: string, b: string): boolean {
  let left: URL;
  let right: URL;
  try {
    left = new URL(a);
    right = new URL(b);
  } catch {
    return false;
  }

  if (left.protocol !== "http:" && left.protocol !== "https:") {
    return false;
  }
  if (right.protocol !== left.protocol) {
    return false;
  }
  if (left.port !== right.port) {
    return false;
  }
  if (!isLoopbackHostname(left.hostname) || !isLoopbackHostname(right.hostname)) {
    return false;
  }
  // Hostnames are localhost and/or 127.0.0.1 with matching scheme and port.
  return true;
}

function originAllowed(allowed: string[], requestOrigin: string): boolean {
  if (allowed.includes(requestOrigin)) {
    return true;
  }
  return allowed.some((entry) => areLoopbackEquivalentOrigins(entry, requestOrigin));
}

export function resolveAllowOrigin(
  corsOriginConfig: string,
  requestOrigin: string | undefined,
): string | undefined {
  const trimmed = corsOriginConfig.trim();
  if (trimmed === "" || trimmed === "*") {
    return "*";
  }

  const allowed = trimmed
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (allowed.length === 0) {
    return "*";
  }

  if (requestOrigin && originAllowed(allowed, requestOrigin)) {
    // Echo the browser Origin so Access-Control-Allow-Origin matches exactly.
    return requestOrigin;
  }

  // Non-browser clients often omit Origin; keep single-origin configs usable for scripts.
  if (!requestOrigin && allowed.length === 1) {
    return allowed[0];
  }

  return undefined;
}

export function createCorsMiddleware(corsOriginConfig: string): Middleware {
  return async (ctx, next) => {
    const allowOrigin = resolveAllowOrigin(corsOriginConfig, getHeader(ctx.req, "origin"));
    if (allowOrigin !== undefined) {
      // Echo an exact allowlisted Origin only. Never pair `*` with credentials.
      // Intentionally omit Access-Control-Allow-Credentials (Bearer headers only).
      ctx.res.setHeader("Access-Control-Allow-Origin", allowOrigin);
      ctx.res.setHeader("Vary", "Origin");
    }

    ctx.res.setHeader(
      "Access-Control-Allow-Methods",
      "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    );
    ctx.res.setHeader(
      "Access-Control-Allow-Headers",
      [
        "Content-Type",
        "Authorization",
        "X-Request-Id",
        "X-User-Id",
        "X-Device-Id",
        "X-Device-Fingerprint",
        DEVICE_APPROVAL_STATUS_HEADER,
        "X-Setup-Token",
        "X-Okkey-Client-Capabilities",
        "X-File-Name",
        "X-File-Mime-Type",
        "X-File-Size",
        "X-Encrypted-Key",
        "X-Attachment-Purpose",
      ].join(", "),
    );

    if (ctx.req.method === "OPTIONS") {
      ctx.res.statusCode = 204;
      ctx.res.end();
      return;
    }

    await next();
  };
}
