import type { WebMessageValues } from "@okkey/i18n";
import { Alert, AlertDescription, AlertTitle } from "@okkey/ui";
import { Link } from "react-router-dom";
import { useMemo } from "react";

import { settingsPath } from "../routes/paths";
import {
  webEnterpriseLicenseBuildPastUpdatesUntil,
  webEnterpriseLicenseExpiresAt,
} from "../workspace/planEntitlements";

type BuildPastUpdatesUntilBannerProps = {
  t: (messageKey: string, values?: WebMessageValues) => string;
  locale: string;
  /** Workspace owners (and equivalent admins) see the banner. */
  isAdmin: boolean;
};

function formatUpdatesUntilDate(iso: string, locale: string): string {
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
 * Admin banner when this Enterprise build was released after updates-until.
 * Modules are off (Free); data stays intact. Hidden when the flag is unset.
 */
export default function BuildPastUpdatesUntilBanner({
  t,
  locale,
  isAdmin,
}: BuildPastUpdatesUntilBannerProps) {
  const past = useMemo(
    () => (isAdmin ? webEnterpriseLicenseBuildPastUpdatesUntil() : false),
    [isAdmin],
  );
  const expiresAt = webEnterpriseLicenseExpiresAt();

  if (!isAdmin || !past || !expiresAt) {
    return null;
  }

  const date = formatUpdatesUntilDate(expiresAt, locale);

  return (
    <Alert
      variant="warning"
      data-testid="build-past-updates-until-banner"
      className="mx-2 mt-2 shrink-0"
    >
      <AlertTitle>{t("web.plan.buildPastUpdatesUntilTitle")}</AlertTitle>
      <AlertDescription>
        <p>{t("web.plan.buildPastUpdatesUntilBody", { date })}</p>
        <p className="mt-2">
          <Link
            to={settingsPath("plan")}
            className="font-medium text-foreground underline decoration-border underline-offset-4"
          >
            {t("web.plan.buildPastUpdatesUntilLink")}
          </Link>
        </p>
      </AlertDescription>
    </Alert>
  );
}
