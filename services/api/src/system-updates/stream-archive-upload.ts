import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { Readable, Transform } from "node:stream";

import { SystemUpdateError } from "./errors.ts";
import { resolveAirgapArchiveMaxBytes } from "./offline-bundle.ts";

export type StagedArchiveUpload = {
  path: string;
  byteLength: number;
  cleanup: () => Promise<void>;
};

/**
 * Directory for staged offline archive uploads.
 * Prefers the install mount when set so large zips stay on the same volume
 * as cosign offline material.
 */
export function offlineUploadStagingDir(env: NodeJS.ProcessEnv = process.env): string {
  const install = (env.OKKEY_INSTALL_DIR ?? "").trim();
  if (install) {
    return path.join(install, "offline-uploads");
  }
  return path.join(tmpdir(), "okkey-offline-uploads");
}

/**
 * Stream an HTTP body to a temp file under the staging directory.
 * Rejects when the body exceeds the air-gap archive ceiling (env-overridable).
 * Always cleans up the file via `cleanup` on success or after a failed read.
 */
export async function streamRequestBodyToTempFile(
  req: IncomingMessage,
  options?: {
    maxBytes?: number;
    directory?: string;
    processEnv?: NodeJS.ProcessEnv;
  },
): Promise<StagedArchiveUpload> {
  const env = options?.processEnv ?? process.env;
  const maxBytes = options?.maxBytes ?? resolveAirgapArchiveMaxBytes(env);
  const contentLength = parseContentLength(req.headers["content-length"]);
  if (contentLength !== null && contentLength > maxBytes) {
    throw new SystemUpdateError(400, "PACKAGE_TOO_LARGE", archiveTooLargeMessage(maxBytes));
  }

  const directory = options?.directory ?? offlineUploadStagingDir(env);
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, `upload-${randomUUID()}.zip`);
  let byteLength = 0;
  let settled = false;

  const cleanup = async (): Promise<void> => {
    if (settled) {
      return;
    }
    settled = true;
    await rm(filePath, { force: true }).catch(() => {});
  };

  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      byteLength += buffer.length;
      if (byteLength > maxBytes) {
        callback(new SystemUpdateError(400, "PACKAGE_TOO_LARGE", archiveTooLargeMessage(maxBytes)));
        return;
      }
      callback(null, buffer);
    },
  });

  try {
    const mocked = (req as IncomingMessage & { body?: unknown }).body;
    if (mocked !== undefined) {
      const bytes = coerceMockedBody(mocked);
      if (bytes.length > maxBytes) {
        throw new SystemUpdateError(400, "PACKAGE_TOO_LARGE", archiveTooLargeMessage(maxBytes));
      }
      await pipeline(Readable.from([bytes]), createWriteStream(filePath));
      byteLength = bytes.length;
    } else {
      await pipeline(req, counter, createWriteStream(filePath));
    }
  } catch (error) {
    await cleanup();
    if (error instanceof SystemUpdateError) {
      throw error;
    }
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline archive upload could not be read");
  }

  if (byteLength === 0) {
    await cleanup();
    throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline archive is empty");
  }

  return {
    path: filePath,
    byteLength,
    cleanup,
  };
}

export function archiveTooLargeMessage(maxBytes: number): string {
  const mb = Math.max(1, Math.floor(maxBytes / 1_000_000));
  return `Offline bundle exceeds the size limit (${mb} MB). Upload a signed .okpkg, a small JSON offline bundle, or an okkey-offline-*.zip release archive within the limit`;
}

function parseContentLength(raw: string | string[] | undefined): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value?.trim()) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function coerceMockedBody(mocked: unknown): Buffer {
  if (typeof mocked === "string") {
    return Buffer.from(mocked);
  }
  if (Buffer.isBuffer(mocked)) {
    return mocked;
  }
  if (mocked instanceof Uint8Array) {
    return Buffer.from(mocked);
  }
  throw new SystemUpdateError(400, "PACKAGE_INVALID", "Offline archive upload could not be read");
}
