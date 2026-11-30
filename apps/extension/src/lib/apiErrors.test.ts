import test from "node:test";
import assert from "node:assert/strict";

import {
  isRevokedOrForbiddenApiError,
  isServerUnreachableError,
  isSessionOrDeviceAuthFailure,
  isUnauthorizedApiError,
} from "./apiErrors.ts";

test("isUnauthorizedApiError matches ApiRequestError-shaped 401", () => {
  assert.equal(isUnauthorizedApiError({ name: "ApiRequestError", status: 401 }), true);
  assert.equal(isUnauthorizedApiError({ name: "ApiRequestError", status: 403 }), false);
  assert.equal(isUnauthorizedApiError({ name: "Error", status: 401 }), false);
  assert.equal(isUnauthorizedApiError(new Error("nope")), false);
  assert.equal(isUnauthorizedApiError(null), false);
});

test("isRevokedOrForbiddenApiError matches 403 and 404 only", () => {
  assert.equal(isRevokedOrForbiddenApiError({ name: "ApiRequestError", status: 403 }), true);
  assert.equal(isRevokedOrForbiddenApiError({ name: "ApiRequestError", status: 404 }), true);
  assert.equal(isRevokedOrForbiddenApiError({ name: "ApiRequestError", status: 401 }), false);
  assert.equal(isRevokedOrForbiddenApiError({ name: "ApiRequestError", status: 500 }), false);
  assert.equal(isRevokedOrForbiddenApiError(new TypeError("Failed to fetch")), false);
});

test("isSessionOrDeviceAuthFailure covers 401/403/404 — no offline unlock", () => {
  assert.equal(isSessionOrDeviceAuthFailure({ name: "ApiRequestError", status: 401 }), true);
  assert.equal(isSessionOrDeviceAuthFailure({ name: "ApiRequestError", status: 403 }), true);
  assert.equal(isSessionOrDeviceAuthFailure({ name: "ApiRequestError", status: 404 }), true);
  assert.equal(isSessionOrDeviceAuthFailure({ name: "ApiRequestError", status: 503 }), false);
  assert.equal(isSessionOrDeviceAuthFailure(new TypeError("Failed to fetch")), false);
});

test("isServerUnreachableError is true for transport failures and 5xx only", () => {
  assert.equal(isServerUnreachableError(new TypeError("Failed to fetch")), true);
  assert.equal(isServerUnreachableError(new Error("network timeout")), true);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 500 }), true);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 503 }), true);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 401 }), false);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 403 }), false);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 404 }), false);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 429 }), false);
});
