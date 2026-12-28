import test from "node:test";
import assert from "node:assert/strict";
import { SYNC_EVENTS_BATCH_MAX } from "@okkey/types";
import { DEFAULT_JSON_BODY_MAX_BYTES } from "../src/http.ts";
import {
  base64EncodedLength,
  ENCRYPTED_BLOB_PAYLOAD_MAX_BYTES,
  JSON_ENVELOPE_OVERHEAD_BYTES,
  MULTI_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES,
  SINGLE_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES,
  SYNC_EVENTS_BATCH_JSON_BODY_MAX_BYTES,
  SYNC_SINGLE_EVENT_JSON_BODY_MIN_BYTES,
  WORKSPACE_KEY_WRAPS_JSON_BODY_MAX_BYTES,
  WORKSPACE_KEY_WRAP_PAYLOAD_MAX_BYTES,
} from "../src/request-body-limits.ts";
import { SYNC_MAX_ENCRYPTED_PAYLOAD_BYTES } from "../src/sync/service.ts";

test("base64EncodedLength matches Buffer base64 output", () => {
  for (const size of [0, 1, 2, 3, 4, 1000, 512 * 1024]) {
    assert.equal(base64EncodedLength(size), Buffer.alloc(size).toString("base64").length);
  }
});

test("a single sync event (512 KiB payload) fits the 1 MiB default JSON limit", () => {
  assert.ok(SYNC_SINGLE_EVENT_JSON_BODY_MIN_BYTES < DEFAULT_JSON_BODY_MAX_BYTES);
});

test("sync batch limit covers a full batch of maximal events", () => {
  const maximalBatch =
    SYNC_EVENTS_BATCH_MAX *
    (base64EncodedLength(SYNC_MAX_ENCRYPTED_PAYLOAD_BYTES) + JSON_ENVELOPE_OVERHEAD_BYTES);
  assert.ok(SYNC_EVENTS_BATCH_JSON_BODY_MAX_BYTES > maximalBatch);
  assert.ok(SYNC_EVENTS_BATCH_JSON_BODY_MAX_BYTES > DEFAULT_JSON_BODY_MAX_BYTES);
});

test("single-blob limit covers a 1 MiB encrypted payload once base64-encoded", () => {
  const encoded = base64EncodedLength(ENCRYPTED_BLOB_PAYLOAD_MAX_BYTES);
  assert.ok(encoded > DEFAULT_JSON_BODY_MAX_BYTES, "base64 expansion is why the default is not enough");
  assert.ok(SINGLE_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES >= encoded + 64 * 1024);
});

test("wrap-list and multi-blob limits keep comfortable headroom", () => {
  const maximalWrap = base64EncodedLength(WORKSPACE_KEY_WRAP_PAYLOAD_MAX_BYTES) + JSON_ENVELOPE_OVERHEAD_BYTES;
  assert.ok(WORKSPACE_KEY_WRAPS_JSON_BODY_MAX_BYTES >= 100 * maximalWrap);
  const maximalBlob = base64EncodedLength(ENCRYPTED_BLOB_PAYLOAD_MAX_BYTES) + JSON_ENVELOPE_OVERHEAD_BYTES;
  assert.ok(MULTI_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES >= 8 * maximalBlob);
  assert.ok(MULTI_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES >= SINGLE_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES);
});
