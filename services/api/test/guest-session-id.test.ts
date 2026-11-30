import assert from "node:assert/strict";
import test from "node:test";

import {
  parseGuestSessionId,
  readGuestSessionIdQuery,
} from "../src/capsule/guest-session-id.ts";
import { testEntityId } from "./test-entity-id.ts";

test("parseGuestSessionId accepts UUID only", () => {
  assert.equal(
    parseGuestSessionId("550e8400-e29b-41d4-a716-446655440000").kind,
    "value",
  );
  assert.equal(parseGuestSessionId(undefined).kind, "absent");
  assert.equal(parseGuestSessionId("   ").kind, "absent");
});

test("parseGuestSessionId rejects legacy guest- tokens and other malformed values", () => {
  assert.equal(parseGuestSessionId(`guest-session-${testEntityId()}`).kind, "invalid");
  assert.equal(parseGuestSessionId(`guest-session-soft-${testEntityId()}`).kind, "invalid");
  assert.equal(parseGuestSessionId("guest-1730000000000-k3j8s2abcd").kind, "invalid");
  assert.equal(parseGuestSessionId("\0").kind, "invalid");
  assert.equal(parseGuestSessionId("550e8400-e29b-41d4-a716-446655440000\0").kind, "invalid");
  assert.equal(parseGuestSessionId("not-a-session").kind, "invalid");
  assert.equal(parseGuestSessionId("guest").kind, "invalid");
  assert.equal(parseGuestSessionId("bad id").kind, "invalid");
  assert.equal(
    readGuestSessionIdQuery("/capsule-approval-requests/1?guestSessionId=%00").kind,
    "invalid",
  );
  assert.equal(
    readGuestSessionIdQuery(
      "/capsule-approval-requests/1?guestSessionId=guest-1730000000000-k3j8s2abcd",
    ).kind,
    "invalid",
  );
  assert.equal(
    readGuestSessionIdQuery("/capsule-approval-requests/1").kind,
    "absent",
  );
});
