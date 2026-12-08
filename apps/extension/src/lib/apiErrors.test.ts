import test from "node:test";
import assert from "node:assert/strict";

import {
  EXTENSION_NO_SERVER_CONNECTION_I18N_KEY,
  formatExtensionPopupError,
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
  assert.equal(isServerUnreachableError(new Error("NetworkError when attempting to fetch resource.")), true);
  assert.equal(isServerUnreachableError(new Error("network timeout")), true);
  assert.equal(isServerUnreachableError(new DOMException("The operation was aborted.", "AbortError")), true);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 500 }), true);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 503 }), true);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 401 }), false);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 403 }), false);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 404 }), false);
  assert.equal(isServerUnreachableError({ name: "ApiRequestError", status: 429 }), false);
  assert.equal(isServerUnreachableError(new Error("crypto init failed")), false);
  assert.equal(isServerUnreachableError("not-an-error"), false);
});

test("formatExtensionPopupError maps unreachable failures to a localized offline message", () => {
  const t = (key: string) => (key === EXTENSION_NO_SERVER_CONNECTION_I18N_KEY ? "No connection to the server" : key);
  assert.equal(formatExtensionPopupError(new TypeError("Failed to fetch"), t), "No connection to the server");
  assert.equal(
    formatExtensionPopupError({ name: "ApiRequestError", status: 503, message: "UNKNOWN: Service Unavailable" }, t),
    "No connection to the server",
  );
  assert.equal(
    formatExtensionPopupError(new Error("NetworkError when attempting to fetch resource."), t),
    "No connection to the server",
  );
  // Auth answers keep their own message path (wipe / sign-in); do not rewrite as offline.
  const unauthorized = Object.assign(new Error("UNAUTHORIZED: expired"), {
    name: "ApiRequestError",
    status: 401,
  });
  assert.equal(formatExtensionPopupError(unauthorized, t), "UNAUTHORIZED: expired");
  assert.equal(formatExtensionPopupError(new Error("crypto init failed"), t), "crypto init failed");
});
