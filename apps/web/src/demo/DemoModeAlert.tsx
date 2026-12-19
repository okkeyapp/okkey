import { Alert, AlertDescription, AlertTitle } from "@okkey/ui";

import { useLocale } from "../locale/LocaleContext";
import { usePublicDemoConfig } from "./usePublicDemoConfig";

/**
 * Inline info alert on guest login screens when the server exposes public demo credentials.
 * Uses the primary-themed `info` Alert variant (not amber warning).
 * Rendered as a normal block below the login form so it matches form width.
 */
export default function DemoModeAlert() {
  const { t } = useLocale();
  const demo = usePublicDemoConfig();

  if (demo.status !== "enabled") {
    return null;
  }

  return (
    <div className="mt-4 w-full" data-testid="auth-demo-alert">
      <Alert variant="info" className="w-full">
        <AlertTitle>{t("auth.demo.alertTitle")}</AlertTitle>
        <AlertDescription>{t("auth.demo.alertBody")}</AlertDescription>
      </Alert>
    </div>
  );
}
