import type { WebMessageValues } from "@okkey/i18n";
import type { LicenseExpiryBannerThreshold } from "@okkey/types";
import { Alert, AlertDescription, AlertTitle } from "@okkey/ui";
import { useMemo } from "react";

import {
  webEnterpriseLicenseExpiresAt,
  webLicenseExpiryBannerThreshold,
} from "../workspace/planEntitlements";

type LicenseExpiryBannerProps = {
  t: (messageKey: string, values?: WebMessageValues) => string;
  locale: string;
  /** Workspace owners (and equivalent admins) see the banner. */
  isAdmin: boolean;
  /** Optional clock override for tests. */
  nowMs?: number;
};

const BANNER_MESSAGE_KEYS: Record<LicenseExpiryBannerThreshold, string> = {
  30: "web.plan.licenseExpiryBanner30",
  7: "web.plan.licenseExpiryBanner7",
  1: "web.plan.licenseExpiryBanner1",
};

function formatExpiryDate(iso: string, locale: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return iso;
  }
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(ms));
  } catch {
    return iso;
  }
}

/**
 * Admin-only pre-expiry banner at 30 / 7 / 1 UTC calendar days before license /
 * subscription end. Hidden after lapse (the existing lapsed note covers that state).
 */
export default function LicenseExpiryBanner({
  t,
  locale,
  isAdmin,
  nowMs,
}: LicenseExpiryBannerProps) {
  const threshold = useMemo(
    () => (isAdmin ? webLicenseExpiryBannerThreshold(nowMs) : null),
    [isAdmin, nowMs],
  );
  const expiresAt = webEnterpriseLicenseExpiresAt();

  if (!isAdmin || threshold == null || !expiresAt) {
    return null;
  }

  const date = formatExpiryDate(expiresAt, locale);

  return (
    <Alert
      variant="warning"
      data-testid="license-expiry-banner"
      data-threshold={String(threshold)}
      className="mx-2 mt-2 shrink-0"
    >
      <AlertTitle>{t("web.plan.licenseExpiryBannerTitle")}</AlertTitle>
      <AlertDescription>{t(BANNER_MESSAGE_KEYS[threshold], { date })}</AlertDescription>
    </Alert>
  );
}
