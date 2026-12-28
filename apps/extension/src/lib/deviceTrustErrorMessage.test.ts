import assert from "node:assert/strict";
import { test } from "node:test";

import {
  accountRestorePageUrl,
  deviceTrustErrorMessage,
  isRawDeviceErrorCode,
} from "./deviceTrustErrorMessage.ts";

const t = (key: string) => `localized:${key}`;

test("maps already-trusted and rebind codes to the recovery explanation", () => {
  assert.equal(
    deviceTrustErrorMessage("DEVICE_FINGERPRINT_ALREADY_TRUSTED", t),
    "localized:web.devicePending.recoveryRequiredBody",
  );
  assert.equal(
    deviceTrustErrorMessage("DEVICE_REBIND_REQUIRES_RECOVERY", t),
    "localized:web.devicePending.recoveryRequiredBody",
  );
});

test("falls back to the generic message for other raw codes", () => {
  for (const code of ["DEVICE_BAD_REQUEST", "SOMETHING_NEW_1", "", null, undefined]) {
    assert.equal(deviceTrustErrorMessage(code, t), "localized:web.devicePending.errorBody");
  }
});

test("keeps human readable messages", () => {
  assert.equal(deviceTrustErrorMessage("Failed to fetch", t), "Failed to fetch");
  assert.equal(isRawDeviceErrorCode("Failed to fetch"), false);
  assert.equal(isRawDeviceErrorCode("DEVICE_BAD_REQUEST"), true);
});

test("builds the web restore page url", () => {
  assert.equal(
    accountRestorePageUrl("https://okkey.example/"),
    "https://okkey.example/account/restore",
  );
  assert.equal(
    accountRestorePageUrl("https://okkey.example"),
    "https://okkey.example/account/restore",
  );
});
