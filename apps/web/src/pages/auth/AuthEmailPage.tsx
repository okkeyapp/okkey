import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { hasPlanFeature } from "@okkey/types";
import { Alert, AlertDescription, AlertTitle, Button, Input } from "@okkey/ui";
import externalSignInModule from "@okkey-enterprise/external-signin";

import { isSignInSsoSlotVisible } from "../../auth-features/registry";
import AppShellLayout from "../../components/app-shell/AppShellLayout";
import OkkeyLogoMark from "../../components/app-shell/OkkeyLogoMark";
import { useAuthVault } from "../../auth/AuthVaultContext";
import { storeCapsuleReturnUrl } from "../../auth/capsuleReturnUrl";
import {
  readLastLoginMethodHint,
  writePendingLoginDiscover,
} from "../../auth/loginMethodStorage";
import { ACCOUNT_LOGIN_METHODS_UI_ENABLED } from "../../auth/accountLoginMethodsFeature";
import { readPendingInviteToken } from "../../auth/pendingInviteStorage";
import DemoModeAlert from "../../demo/DemoModeAlert";
import { getPublicDemoConfigSnapshot } from "../../demo/publicDemoConfig";
import { usePublicDemoConfig } from "../../demo/usePublicDemoConfig";
import {
  ACCOUNT_NEW_PATH,
  AUTH_MASTER_PASSWORD_PATH,
  AUTH_OTP_PATH,
  AUTH_WEBAUTHN_PATH,
  PRIVACY_POLICY_PATH,
  SETUP_PATH,
} from "../../routes/paths";
import { useLocale } from "../../locale/LocaleContext";
import { createSetupApiClient } from "../../setup/setupApi";
import { emailStartErrorI18nKey } from "./emailStartErrors";
import { shouldPromptMasterPasswordLogin } from "./masterPasswordLogin";
import {
  webDeploymentMode,
  webPlanEntitlementOptions,
} from "../../workspace/planEntitlements";

function initialAuthEmail(invitedEmail: string): string {
  if (invitedEmail) {
    return invitedEmail;
  }
  const demo = getPublicDemoConfigSnapshot();
  if (demo.status === "enabled") {
    return demo.config.email;
  }
  return readLastLoginMethodHint()?.email || "";
}

function shouldSkipEmailCode(start: {
  authStateId?: string;
  bootstrapRequired?: boolean;
  inviteRegistration?: boolean;
}): boolean {
  return Boolean(
    start.authStateId && (start.bootstrapRequired || start.inviteRegistration),
  );
}

export default function AuthEmailPage() {
  const { t, locale } = useLocale();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const invitedEmail = searchParams.get("email")?.trim() ?? "";
  const returnTo = searchParams.get("returnTo")?.trim() ?? "";
  const forceEmail = searchParams.get("method") === "email";
  const { authClient, setEmailChallenge, setRegistrationAuthStateId, updateLocalProfile } =
    useAuthVault();
  const demo = usePublicDemoConfig();
  const demoEnabled = demo.status === "enabled";
  const [email, setEmail] = useState(() => initialAuthEmail(invitedEmail));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emailLocked = Boolean(invitedEmail) || demoEnabled;

  useEffect(() => {
    if (webDeploymentMode() !== "self_hosted") {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const status = await createSetupApiClient().getStatus();
        if (!cancelled && status.required) {
          navigate(SETUP_PATH, { replace: true });
        }
      } catch {
        /* keep email page if status probe fails */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  useEffect(() => {
    if (invitedEmail) {
      setEmail(invitedEmail);
      return;
    }
    if (demo.status === "enabled") {
      setEmail(demo.config.email);
    }
  }, [invitedEmail, demo]);

  useEffect(() => {
    if (returnTo.startsWith("/capsule/")) {
      storeCapsuleReturnUrl(returnTo);
    }
  }, [returnTo]);

  async function startEmailOtp(trimmed: string) {
    const inviteToken = readPendingInviteToken() ?? undefined;
    const start = await authClient.startEmailLogin(trimmed, locale, {
      ...(inviteToken ? { inviteToken } : {}),
    });
    updateLocalProfile({ email: trimmed });
    // First-run bootstrap or valid invite: skip OTP, go straight to registration.
    if (shouldSkipEmailCode(start) && start.authStateId) {
      setRegistrationAuthStateId(start.authStateId);
      navigate(ACCOUNT_NEW_PATH, { replace: true });
      return;
    }
    setEmailChallenge(trimmed, start.challengeId, start.resendAvailableAt, start.emailDeliverable);
    if (shouldPromptMasterPasswordLogin(start)) {
      navigate(AUTH_MASTER_PASSWORD_PATH, { replace: true });
      return;
    }
    navigate(AUTH_OTP_PATH, { replace: true });
  }

  const planHasSso = hasPlanFeature(undefined, "sso", webPlanEntitlementOptions(null));
  const SignInWithSsoSlot = externalSignInModule.SignInWithSsoSlot;
  const showSsoSlot = isSignInSsoSlotVisible({
    slotRegistered: SignInWithSsoSlot != null,
    planHasSso,
  });

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (forceEmail || !ACCOUNT_LOGIN_METHODS_UI_ENABLED) {
        await startEmailOtp(trimmed);
        return;
      }
      const discovered = await authClient.discoverLoginMethods({ email: trimmed });
      writePendingLoginDiscover({
        email: trimmed,
        primary: discovered.primary,
        methods: discovered.methods,
      });
      updateLocalProfile({ email: trimmed });
      if (discovered.primary === "passkey" || discovered.primary === "hardware_key") {
        navigate(`${AUTH_WEBAUTHN_PATH}?method=${discovered.primary}`, { replace: true });
        return;
      }
      await startEmailOtp(trimmed);
    } catch (err) {
      if (import.meta.env.DEV) {
        console.error("[auth/email/start]", err);
      }
      try {
        setError(t(emailStartErrorI18nKey(err)));
      } catch {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AppShellLayout
      title={t("auth.email.title")}
      description={t("auth.email.description")}
      logo={<OkkeyLogoMark className="h-[60px] w-[61px]" />}
    >
      <form onSubmit={handleSubmit} className="flex w-full flex-col gap-6" noValidate>
        {error ? (
          <Alert variant="error">
            <AlertTitle>{t("unlock.errorTitle")}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex w-full flex-col gap-3">
          <label htmlFor="auth-email" className="okkey-small font-medium text-copy-primary">
            {t("auth.email.labelEmail")}
          </label>
          <Input
            id="auth-email"
            name="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder={t("auth.email.placeholderEmail")}
            value={email}
            onChange={(e) => {
              if (emailLocked) {
                return;
              }
              setEmail(e.target.value);
            }}
            disabled={demoEnabled}
            readOnly={Boolean(invitedEmail) && !demoEnabled}
            aria-readonly={invitedEmail && !demoEnabled ? true : undefined}
          />
        </div>
        <Button type="submit" variant="default" className="w-full" disabled={submitting}>
          {t("auth.email.submit")}
        </Button>
        {showSsoSlot && SignInWithSsoSlot ? (
          <div className="flex w-full flex-col gap-3" data-testid="auth-sso-slot">
            <p className="text-center text-xs leading-4 text-copy-secondary">
              {t("auth.email.ssoDivider")}
            </p>
            <SignInWithSsoSlot t={t} planHasSso={planHasSso} />
          </div>
        ) : null}
        <p className="text-center text-xs leading-4 text-copy-secondary">
          {t("auth.email.legalBeforeLink")}
          <Link
            to={PRIVACY_POLICY_PATH}
            className="text-copy-secondary underline decoration-solid underline-offset-2 hover:text-copy-primary"
          >
            {t("auth.email.privacyLink")}
          </Link>
          {t("auth.email.legalAfterLink")}
        </p>
      </form>
      <DemoModeAlert />
    </AppShellLayout>
  );
}
