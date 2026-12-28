import { SYNC_EVENTS_BATCH_MAX } from "@okkey/types";

import { MAX_ENCRYPTED_PAYLOAD_BYTES } from "./capsule/service.ts";
import { SYNC_MAX_ENCRYPTED_PAYLOAD_BYTES } from "./sync/service.ts";
import { WORKSPACE_PERSONAL_SYNC_MAX_ENCRYPTED_PAYLOAD_BYTES } from "./workspace-personal-sync/service.ts";
import { WRAP_PAYLOAD_MAX_BYTES } from "./workspace-key/removal.ts";

/**
 * Explicit JSON body limits for routes that legitimately exceed the 1 MiB default
 * (`DEFAULT_JSON_BODY_MAX_BYTES` in http.ts). Every value is derived from the
 * payload limits enforced later by the services, plus headroom for the JSON
 * envelope (ids, signatures, metadata), so a valid request is never cut off
 * while a hostile one is stopped long before it is fully buffered.
 */

/** Size of `bytes` raw bytes once base64-encoded (with padding). */
export function base64EncodedLength(bytes: number): number {
  return 4 * Math.ceil(bytes / 3);
}

/** Per-item JSON envelope allowance (ids, versions, signatures, metadata). */
export const JSON_ENVELOPE_OVERHEAD_BYTES = 16 * 1024;

/**
 * One sync event: 512 KiB payload -> ~683 KiB base64, plus envelope. Fits the 1 MiB
 * default, so single-event routes keep using plain `readJsonBody`.
 */
export const SYNC_SINGLE_EVENT_JSON_BODY_MIN_BYTES =
  base64EncodedLength(
    Math.max(SYNC_MAX_ENCRYPTED_PAYLOAD_BYTES, WORKSPACE_PERSONAL_SYNC_MAX_ENCRYPTED_PAYLOAD_BYTES),
  ) + JSON_ENVELOPE_OVERHEAD_BYTES;

/**
 * POST /vaults/:vaultId/events/batch: SYNC_EVENTS_BATCH_MAX events, each a base64
 * encrypted payload of up to 512 KiB plus per-event envelope, plus 64 KiB of slack.
 * About 72 MB in the worst case.
 */
export const SYNC_EVENTS_BATCH_JSON_BODY_MAX_BYTES =
  SYNC_EVENTS_BATCH_MAX *
    (base64EncodedLength(SYNC_MAX_ENCRYPTED_PAYLOAD_BYTES) + JSON_ENVELOPE_OVERHEAD_BYTES) +
  64 * 1024;

/**
 * Requests carrying exactly one encrypted blob (payload up to 1 MiB -> ~1.37 MiB base64):
 * registration complete (encrypted_private_key) and ML-DSA identity key upload.
 * 2 MiB leaves room for the remaining small fields.
 */
export const SINGLE_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Lists of workspace key wraps (one per member, payload up to 64 KiB -> ~86 KiB base64
 * each). 32 MiB covers several hundred members even if every wrap were maximal,
 * and tens of thousands of realistically sized wraps.
 */
export const WORKSPACE_KEY_WRAPS_JSON_BODY_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Requests that carry several encrypted blobs of up to 1 MiB each (~1.37 MiB base64):
 * capsules (payload, metadata, owner key wrap, file and attachment payloads),
 * shared-vault creation/sharing/rotation/role changes and vault access updates
 * (a vault key per member). 64 MiB allows ~45 maximal blobs per request.
 */
export const MULTI_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES = 64 * 1024 * 1024;

/** Largest encrypted blob payload (bytes before base64) accepted by the blob parsers. */
export const ENCRYPTED_BLOB_PAYLOAD_MAX_BYTES = MAX_ENCRYPTED_PAYLOAD_BYTES;

/** Largest workspace key wrap payload (bytes before base64). */
export const WORKSPACE_KEY_WRAP_PAYLOAD_MAX_BYTES = WRAP_PAYLOAD_MAX_BYTES;
