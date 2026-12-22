import assert from "node:assert/strict";
import test from "node:test";

import {
  licenseExpiryDaysRemaining,
  resolveLicenseExpiryBannerThreshold,
  utcCalendarDayMs,
} from "../../../packages/types/src/plan-features.ts";

/** Fixed "now" at 2026-06-15T12:00:00.000Z so local TZ cannot shift the UTC day. */
const NOW_MS = Date.parse("2026-06-15T12:00:00.000Z");

function expiresInDays(days: number): string {
  const dayMs = utcCalendarDayMs(NOW_MS) + days * 24 * 60 * 60 * 1000;
  return new Date(dayMs).toISOString();
}

test("licenseExpiryDaysRemaining uses UTC calendar days", () => {
  assert.equal(licenseExpiryDaysRemaining(expiresInDays(31), NOW_MS), 31);
  assert.equal(licenseExpiryDaysRemaining(expiresInDays(30), NOW_MS), 30);
  assert.equal(licenseExpiryDaysRemaining(expiresInDays(8), NOW_MS), 8);
  assert.equal(licenseExpiryDaysRemaining(expiresInDays(7), NOW_MS), 7);
  assert.equal(licenseExpiryDaysRemaining(expiresInDays(2), NOW_MS), 2);
  assert.equal(licenseExpiryDaysRemaining(expiresInDays(1), NOW_MS), 1);
  assert.equal(licenseExpiryDaysRemaining(expiresInDays(0), NOW_MS), 0);
  assert.equal(licenseExpiryDaysRemaining(null, NOW_MS), null);
  assert.equal(licenseExpiryDaysRemaining("not-a-date", NOW_MS), null);
});

test("resolveLicenseExpiryBannerThreshold windows: 31/30/8/7/2/1/0", () => {
  assert.equal(resolveLicenseExpiryBannerThreshold(31), null);
  assert.equal(resolveLicenseExpiryBannerThreshold(30), 30);
  assert.equal(resolveLicenseExpiryBannerThreshold(8), 30);
  assert.equal(resolveLicenseExpiryBannerThreshold(7), 7);
  assert.equal(resolveLicenseExpiryBannerThreshold(2), 7);
  assert.equal(resolveLicenseExpiryBannerThreshold(1), 1);
  assert.equal(resolveLicenseExpiryBannerThreshold(0), null);
  assert.equal(resolveLicenseExpiryBannerThreshold(-1), null);
  assert.equal(resolveLicenseExpiryBannerThreshold(null), null);
});
