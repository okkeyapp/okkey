import { OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES } from "@okkey/types";
import { describe, expect, it } from "vitest";

import { isOfflineArchiveStreamUpload, readOfflineUpload } from "./read-offline-upload";

/** jsdom's File/Blob does not implement `.text()` or `.arrayBuffer()`. */
function fileFromBytes(bytes: Uint8Array, name: string, type: string): File {
  const file = new File([bytes], name, { type });
  const copy = bytes.slice();
  if (typeof file.text !== "function") {
    Object.defineProperty(file, "text", {
      value: async () => new TextDecoder().decode(copy),
    });
  }
  if (typeof file.arrayBuffer !== "function") {
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
    });
  }
  if (typeof file.slice !== "function") {
    Object.defineProperty(file, "slice", {
      value: (start?: number, end?: number) => {
        const sliced = copy.subarray(start ?? 0, end ?? copy.length);
        return fileFromBytes(sliced, name, type);
      },
    });
  }
  Object.defineProperty(file, "size", { value: copy.byteLength });
  return file;
}

describe("offline upload", () => {
  it("keeps a JSON bundle document for the apply call", async () => {
    const document = {
      format: "okkey-offline-bundle",
      formatVersion: 1,
      archiveBase64: "AAAA",
    };
    const file = fileFromBytes(
      new TextEncoder().encode(JSON.stringify(document)),
      "release.okbundle",
      "application/json",
    );
    await expect(readOfflineUpload(file)).resolves.toEqual(document);
  });

  it("wraps a small zip archive so the apply call can verify it", async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]);
    const file = fileFromBytes(bytes, "release.zip", "application/zip");
    const document = (await readOfflineUpload(file)) as { format: string; archiveBase64: string };
    expect(document.format).toBe("okkey-offline-bundle");
    expect(document.archiveBase64).toBe(btoa("PK\u0003\u0004\u0000"));
  });

  it("marks a large zip for streaming upload without buffering archiveBase64", async () => {
    const bytes = new Uint8Array(OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES + 1);
    bytes[0] = 0x50;
    bytes[1] = 0x4b;
    bytes[2] = 0x03;
    bytes[3] = 0x04;
    const file = fileFromBytes(bytes, "okkey-offline-1.2.0.zip", "application/zip");
    const document = await readOfflineUpload(file);
    expect(isOfflineArchiveStreamUpload(document)).toBe(true);
    expect(document).toEqual({
      format: "okkey-offline-bundle",
      formatVersion: 1,
      streamUpload: true,
    });
  });
});
