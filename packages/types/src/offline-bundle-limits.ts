/**
 * Offline update package / combined archive size limits (web UI).
 *
 * Keep numeric literals in lockstep with `BUNDLE_MAX_*` in
 * `services/api/src/system-updates/offline-bundle.ts`. The API/update-agent
 * path cannot import this package (CLI and e2e load the API module without a
 * built types dist). Unit tests assert the values match.
 *
 * Packages are signed JSON image manifests (typically a few KiB each), not
 * container layers. 1_000_000 bytes for the zip archive is intentional headroom
 * above real core+enterprise bundles without allowing multi-megabyte uploads
 * on the legacy JSON/`archiveBase64` path.
 *
 * Full release air-gap archives (`okkey-offline-<version>.zip` with cosign
 * material) use the larger air-gap ceiling and the streaming upload endpoint.
 *
 * Body limits for JSON that carries the archive as base64, and for the apply
 * request envelope, are derived from the small archive limit.
 */

/** Compressed `.okbundle` / `.zip` archive ceiling for the JSON/base64 path (bytes). */
export const OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES = 1_000_000;

/**
 * Compressed release / air-gap zip ceiling for streaming upload (bytes).
 * Matches `BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES` in the API offline-bundle module.
 */
export const OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES = 512_000_000;

/**
 * Max JSON document size when the archive is embedded as `archiveBase64`
 * (or a single signed `.okpkg`). Base64 expands by 4/3, plus a small envelope.
 */
export const OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES =
  4 * Math.ceil(OFFLINE_BUNDLE_MAX_ARCHIVE_BYTES / 3) + 2048;

/**
 * Max HTTP body for `POST /system/updates/apply` when `source=file`.
 * Covers the document plus the small `{ source, document }` wrapper.
 */
export const OFFLINE_BUNDLE_MAX_APPLY_BODY_BYTES = OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES + 512;

/**
 * Nginx `client_max_body_size` for `/system/updates/` JSON apply (mebibytes).
 * Must be ≥ {@link OFFLINE_BUNDLE_MAX_APPLY_BODY_BYTES} with a small margin;
 * must not be orders of magnitude larger than that path needs.
 */
export const OFFLINE_BUNDLE_NGINX_CLIENT_MAX_BODY_SIZE_MB = 2;

/**
 * Nginx `client_max_body_size` for `POST /system/updates/apply-archive`
 * (mebibytes). Must cover {@link OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES}.
 */
export const OFFLINE_BUNDLE_NGINX_AIRGAP_CLIENT_MAX_BODY_SIZE_MB = 512;

/** True when a selected offline upload file exceeds the shared UI/server JSON ceiling. */
export function isOfflineUploadTooLarge(sizeBytes: number): boolean {
  return !Number.isFinite(sizeBytes) || sizeBytes < 0 || sizeBytes > OFFLINE_BUNDLE_MAX_DOCUMENT_BYTES;
}

/**
 * True when a binary offline release archive exceeds the air-gap streaming ceiling.
 */
export function isOfflineArchiveUploadTooLarge(sizeBytes: number): boolean {
  return (
    !Number.isFinite(sizeBytes) ||
    sizeBytes < 0 ||
    sizeBytes > OFFLINE_BUNDLE_MAX_AIRGAP_ARCHIVE_BYTES
  );
}
