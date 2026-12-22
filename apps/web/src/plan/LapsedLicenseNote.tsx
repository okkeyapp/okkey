import type { WebMessageValues } from "@okkey/i18n";
import { Link } from "react-router-dom";

import { settingsPath } from "../routes/paths";

type LapsedLicenseNoteProps = {
  t: (messageKey: string, values?: WebMessageValues) => string;
  /** Which copy block to show. */
  variant?: "sharedVault" | "growth" | "module";
  className?: string;
};

/**
 * Explanatory note when a paid plan has lapsed (self-hosted license or SaaS subscription).
 * Links to the plan / license settings section for renewal.
 */
export default function LapsedLicenseNote({
  t,
  variant = "sharedVault",
  className,
}: LapsedLicenseNoteProps) {
  const prefixKey =
    variant === "growth"
      ? "web.plan.lapsedGrowthPrefix"
      : variant === "module"
        ? "web.plan.lapsedModulePrefix"
        : "web.plan.lapsedSharedVaultPrefix";
  const linkKey = variant === "module" ? "web.plan.lapsedModuleLink" : "web.plan.lapsedRenewLink";

  return (
    <p
      data-testid="lapsed-license-note"
      data-variant={variant}
      className={className ?? "text-sm leading-5 text-muted-foreground"}
    >
      {t(prefixKey)}
      <Link
        to={settingsPath("plan")}
        className="font-medium text-foreground underline decoration-border underline-offset-4"
      >
        {t(linkKey)}
      </Link>
    </p>
  );
}
