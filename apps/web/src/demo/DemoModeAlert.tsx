import { Alert, AlertDescription, AlertTitle } from "@okkey/ui";

import { useLocale } from "../locale/LocaleContext";
import { usePublicDemoConfig } from "./usePublicDemoConfig";

/**
 * Floating warning on guest login screens when the server exposes public demo credentials.
 * Positioned under the language chrome so it does not cover form controls.
 */
export default function DemoModeAlert() {
  const { t } = useLocale();
  const demo = usePublicDemoConfig();

  if (demo.status !== "enabled") {
    return null;
  }

  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-0 z-sticky px-4 pt-20 sm:px-6"
      data-testid="auth-demo-alert"
    >
      <Alert variant="warning" className="pointer-events-auto mx-auto max-w-3xl shadow-lg">
        <AlertTitle>{t("auth.demo.alertTitle")}</AlertTitle>
        <AlertDescription>{t("auth.demo.alertBody")}</AlertDescription>
      </Alert>
    </div>
  );
}
