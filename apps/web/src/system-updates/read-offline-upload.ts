import {
  OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES,
  OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES,
} from "@okkey/types";

/** File picker for the current offline apply call. */

export const OFFLINE_UPLOAD_ACCEPT =
  "application/json,.okpkg,.json,.okbundle,.zip,application/zip";

/** Marker returned when the selected zip must use the streaming apply-archive endpoint. */
export type OfflineArchiveStreamUpload = {
  format: "okkey-offline-bundle";
  formatVersion: 1;
  streamUpload: true;
};

export function isOfflineArchiveStreamUpload(value: unknown): value is OfflineArchiveStreamUpload {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.format === "okkey-offline-bundle" &&
    record.formatVersion === 1 &&
    record.streamUpload === true
  );
}

export async function readOfflineUpload(file: File): Promise<unknown> {
  const name = file.name.trim().toLowerCase();
  const isArchiveName = name.endsWith(".okbundle") || name.endsWith(".zip");

  // Large release zips: decide without buffering the whole file in memory.
  if (isArchiveName && file.size > OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES) {
    if (file.size > OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES) {
      throw new Error("PACKAGE_TOO_LARGE");
    }
    const head = await readFileHead(file, 64);
    const trimmed = new TextDecoder().decode(head).trimStart();
    if (trimmed.startsWith("{")) {
      // Legacy JSON+base64 documents cannot use the streaming zip endpoint.
      throw new Error("PACKAGE_TOO_LARGE");
    }
    return {
      format: "okkey-offline-bundle",
      formatVersion: 1,
      streamUpload: true,
    } satisfies OfflineArchiveStreamUpload;
  }

  const bytes = await readFileBytes(file);
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    if (!isArchiveName) {
      throw new Error("PACKAGE_INVALID");
    }
    if (bytes.byteLength > OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES) {
      throw new Error("PACKAGE_TOO_LARGE");
    }
    if (bytes.byteLength > OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES) {
      return {
        format: "okkey-offline-bundle",
        formatVersion: 1,
        streamUpload: true,
      } satisfies OfflineArchiveStreamUpload;
    }
    return {
      format: "okkey-offline-bundle",
      formatVersion: 1,
      archiveBase64: bytesToBase64(bytes),
    };
  }
}

/** jsdom's File often has no `.text()` or `.arrayBuffer()`. FileReader covers that. */
function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    return file.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
        return;
      }
      reject(new Error("PACKAGE_INVALID"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("PACKAGE_INVALID"));
    reader.readAsArrayBuffer(file);
  });
}

function readFileHead(file: File, maxBytes: number): Promise<Uint8Array> {
  if (typeof file.slice === "function" && typeof Blob !== "undefined") {
    const slice = file.slice(0, maxBytes);
    if (typeof slice.arrayBuffer === "function") {
      return slice.arrayBuffer().then((buffer) => new Uint8Array(buffer));
    }
  }
  return readFileBytes(file).then((bytes) => bytes.subarray(0, maxBytes));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}
