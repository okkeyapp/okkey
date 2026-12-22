import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { Readable } from "node:stream";

import { SystemUpdateError } from "./errors.ts";
import {
  MAX_KEY_STATEMENTS,
  type RegistryAccessHint,
  type RegistryPullCredentials,
  type SignedKeyStatement,
} from "./package-format.ts";
import type { UpdateAgentClient, UpdateJob } from "./service.ts";

export function createHttpUpdateAgentClient(options: {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}): UpdateAgentClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = options.baseUrl.trim().replace(/\/$/, "");
  const token = options.token.trim();

  return {
    async start(
      document: unknown,
      startOptions?: {
        registryCredentials?: RegistryPullCredentials;
        registryAccess?: RegistryAccessHint;
        keyStatements?: SignedKeyStatement[];
      },
    ): Promise<UpdateJob> {
      const credentials = startOptions?.registryCredentials;
      const access = startOptions?.registryAccess;
      const keyStatements = mergeKeyStatements(document, startOptions?.keyStatements);
      const body =
        credentials || access || keyStatements
          ? {
              ...(document as Record<string, unknown>),
              ...(credentials ? { registryCredentials: credentials } : {}),
              ...(access ? { registryAccess: access } : {}),
              ...(keyStatements ? { keyStatements } : {}),
            }
          : document;
      try {
        const job = await request(baseUrl, token, fetchImpl, "POST", "/v1/jobs", {
          kind: "json",
          body,
        });
        return redactJob(job, credentials);
      } catch (error) {
        if (credentials && error instanceof SystemUpdateError) {
          throw new SystemUpdateError(error.statusCode, error.code, redactSecrets(error.message, credentials));
        }
        throw error;
      }
    },
    async startArchive(archive: Buffer | { path: string }): Promise<UpdateJob> {
      const prepared = await prepareArchiveBody(archive);
      return request(baseUrl, token, fetchImpl, "POST", "/v1/jobs", {
        kind: "zip",
        body: prepared.body,
        contentLength: prepared.contentLength,
        timeoutMs: 600_000,
      });
    },
    async get(jobId: string): Promise<UpdateJob | null> {
      try {
        return await request(baseUrl, token, fetchImpl, "GET", `/v1/jobs/${encodeURIComponent(jobId)}`);
      } catch (error) {
        if (error instanceof SystemUpdateError && error.statusCode === 404) {
          return null;
        }
        throw error;
      }
    },
  };
}

export function unavailableUpdateAgent(): UpdateAgentClient {
  return {
    async start(): Promise<UpdateJob> {
      throw new SystemUpdateError(
        503,
        "UPDATE_AGENT_UNAVAILABLE",
        "The update agent is not available. Nothing was applied",
      );
    },
    async startArchive(): Promise<UpdateJob> {
      throw new SystemUpdateError(
        503,
        "UPDATE_AGENT_UNAVAILABLE",
        "The update agent is not available. Nothing was applied",
      );
    },
    async get(): Promise<UpdateJob | null> {
      throw new SystemUpdateError(
        503,
        "UPDATE_AGENT_UNAVAILABLE",
        "The update agent is not available",
      );
    },
  };
}

/** Package-embedded statements first, then feed statements. Undefined when the feed adds none. */
function mergeKeyStatements(
  document: unknown,
  feedStatements: SignedKeyStatement[] | undefined,
): unknown[] | undefined {
  if (!feedStatements || feedStatements.length === 0) {
    return undefined;
  }
  const record =
    document && typeof document === "object" && !Array.isArray(document)
      ? (document as Record<string, unknown>)
      : {};
  const embedded = Array.isArray(record.keyStatements) ? (record.keyStatements as unknown[]) : [];
  return [...embedded, ...feedStatements].slice(0, MAX_KEY_STATEMENTS);
}

type AgentRequestBody =
  | { kind: "json"; body: unknown }
  | { kind: "zip"; body: BodyInit; contentLength?: number; timeoutMs?: number };

async function prepareArchiveBody(
  archive: Buffer | { path: string },
): Promise<{ body: BodyInit; contentLength?: number }> {
  if (Buffer.isBuffer(archive)) {
    return { body: archive, contentLength: archive.length };
  }
  const info = await stat(archive.path);
  // Prefer a Buffer for modest archives so fetch does not need duplex streaming.
  // Large release zips stream from disk.
  if (info.size <= 8_000_000) {
    const bytes = await readFile(archive.path);
    return { body: bytes, contentLength: bytes.length };
  }
  const nodeStream = createReadStream(archive.path);
  const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;
  return { body: webStream, contentLength: info.size };
}

async function request(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch,
  method: "GET" | "POST",
  path: string,
  body?: AgentRequestBody,
): Promise<UpdateJob> {
  if (!baseUrl || !token) {
    throw new SystemUpdateError(
      503,
      "UPDATE_AGENT_UNAVAILABLE",
      "The update agent is not configured. Nothing was applied",
    );
  }
  let response: Response;
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    };
    let requestBody: BodyInit | undefined;
    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(body?.kind === "zip" ? (body.timeoutMs ?? 600_000) : 20_000),
    };
    if (body?.kind === "json") {
      headers["Content-Type"] = "application/json";
      requestBody = JSON.stringify(body.body);
    } else if (body?.kind === "zip") {
      headers["Content-Type"] = "application/zip";
      if (body.contentLength !== undefined) {
        headers["Content-Length"] = String(body.contentLength);
      }
      requestBody = body.body;
      // Node fetch requires duplex when the body is a stream.
      if (typeof requestBody === "object" && requestBody !== null && "getReader" in (requestBody as object)) {
        (init as RequestInit & { duplex?: string }).duplex = "half";
      }
    }
    init.body = requestBody;
    response = await fetchImpl(`${baseUrl}${path}`, init);
  } catch {
    throw new SystemUpdateError(
      503,
      "UPDATE_AGENT_UNAVAILABLE",
      "The update agent could not be reached. Nothing was applied",
    );
  }
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const record = parsed && typeof parsed === "object" ? (parsed as { error?: string; message?: string }) : {};
    throw new SystemUpdateError(
      response.status,
      record.error || "APPLY_FAILED",
      record.message || "The update agent rejected the request. Nothing was applied",
    );
  }
  const job = parsed && typeof parsed === "object" ? (parsed as { job?: UpdateJob }).job : undefined;
  if (!job || typeof job.id !== "string") {
    throw new SystemUpdateError(502, "APPLY_FAILED", "The update agent returned an invalid job");
  }
  return job;
}

function redactJob(job: UpdateJob, credentials: RegistryPullCredentials | undefined): UpdateJob {
  if (!credentials || !job.errorMessage) {
    return job;
  }
  return { ...job, errorMessage: redactSecrets(job.errorMessage, credentials) };
}

function redactSecrets(message: string, credentials: RegistryPullCredentials): string {
  return [credentials.password, credentials.username, credentials.server].reduce(
    (text, secret) => (secret ? text.split(secret).join("[redacted]") : text),
    message,
  );
}
