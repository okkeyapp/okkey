import {
  OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES,
  OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES,
  OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES,
  isOfflineArchiveUploadTooLarge,
  isOfflineUploadTooLarge,
} from "@okkey/types";
import { describe, expect, it } from "vitest";

import {
  OFFLINE_ARCHIVE_MAX_SIZE_BYTES,
  OFFLINE_PACKAGE_MAX_SIZE_BYTES,
  offlineFileExceedsSizeLimit,
} from "./offline-files";

describe("offline upload size limit", () => {
  it("shares the server document ceiling with the UI picker", () => {
    expect(OFFLINE_PACKAGE_MAX_SIZE_BYTES).toBe(OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES);
    expect(OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES).toBeGreaterThan(OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES);
    expect(OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES).toBe(
      4 * Math.ceil(OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES / 3) + 2048,
    );
  });

  it("rejects signed package JSON larger than the shared document limit immediately", () => {
    expect(offlineFileExceedsSizeLimit({ name: "core.okpkg", size: OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES })).toBe(
      false,
    );
    expect(
      offlineFileExceedsSizeLimit({ name: "core.okpkg", size: OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES + 1 }),
    ).toBe(true);
    expect(isOfflineUploadTooLarge(OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES + 1)).toBe(true);
    expect(offlineFileExceedsSizeLimit({ name: "core.okpkg", size: 0 })).toBe(false);
  });

  it("allows combined archives up to the air-gap streaming ceiling", () => {
    expect(OFFLINE_ARCHIVE_MAX_SIZE_BYTES).toBe(OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES);
    expect(
      offlineFileExceedsSizeLimit({
        name: "okkey-offline-1.0.0.zip",
        size: OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES + 1,
      }),
    ).toBe(false);
    expect(
      offlineFileExceedsSizeLimit({
        name: "okkey-offline-1.0.0.zip",
        size: OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES,
      }),
    ).toBe(false);
    expect(
      offlineFileExceedsSizeLimit({
        name: "okkey-offline-1.0.0.zip",
        size: OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES + 1,
      }),
    ).toBe(true);
    expect(isOfflineArchiveUploadTooLarge(OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES + 1)).toBe(true);
  });
});
