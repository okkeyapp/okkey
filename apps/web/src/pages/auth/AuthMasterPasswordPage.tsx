import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApiRequestError } from "@okkey/api";
import { deriveLoginKey, initCrypto, wipeBytes } from "@okkey/crypto";
import type { AccessTokenResponseDto } from "@okkey/types";
import { Alert, AlertDescription, AlertTitle, Button, Input } from "@okkey/ui";

import AppShellLayout from "../../components/app-shell/AppShellLayout";
import OkkeyLogoMark from "../../components/app-shell/OkkeyLogoMark";
import { createAuthenticatedCoreClient } from "../../api/client";
import { useAuthVault } from "../../auth/AuthVaultContext";
import { bytesToBase64 } from "../../auth/base64";
import { clearPendingVaultBundle } from "../../auth/localVaultBundle";
import { consumeCapsuleReturnUrl } from "../../auth/capsuleReturnUrl";
import { completeExtensionAuthHandoffIfPending } from "../../auth/completeExtensionAuthHandoff";
import { navigateAfterSession } from "../../auth/redirectAfterLogin";
import { writeLastLoginMethodHint } from "../../auth/loginMethodStorage";
import DemoModeAlert from "../../demo/DemoModeAlert";
import { getPublicDemoConfigSnapshot } from "../../demo/publicDemoConfig";
import { usePublicDemoConfig } from "../../demo/usePublicDemoConfig";
import { useLocale } from "../../locale/LocaleContext";
import { AUTH_EMAIL_PATH, AUTH_OTP_PATH, AUTH_TWO_FACTOR_PATH, ITEMS_PATH } from "../../routes/paths";
import { SETTINGS_POPUP_ID, buildPopupQueryValue, popupQuerySearch } from "../../routes/popupQuery";
import { decideTotpEnrollmentOffer } from "./totpEnrollmentOffer";

function initialDemoMasterPassword(): string {
  const demo = getPublicDemoConfigSnapshot();
  return demo.status === "enabled" ? demo.config.masterPassword : "";
}

function loginErrorKey(err: unknown): string {
  if (err instanceof ApiRequestError) {
    if (err.body.error === "AUTH_RATE_LIMITED") {
      return "auth.masterPassword.errorRateLimited";
    }
    if (err.body.error === "AUTH_EMAIL_CODE_REQUIRED") {
      return "auth.masterPassword.errorUseEmailCode";
    }
  }
  return "auth.masterPassword.errorFailed";
}

export default function AuthMasterPasswordPage() {
  const { t } = useLocale();
  const navigate = useNavigate();
  const {
    authClient,
    pendingEmail,
    emailChallengeId,
    clearEmailLoginFlow,
    setTwoFactorAuthStateId,
    applyAccessTokenResponse,
    retainLoginMasterPasswordForAutoUnlock,
    clearLoginMasterPasswordForAutoUnlock,
  } = useAuthVault();
  const email = pendingEmail ?? "";
  const demo = usePublicDemoConfig();
  const demoEnabled = demo.status === "enabled";
  const [masterPassword, setMasterPassword] = useState(initialDemoMasterPassword);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingSession, setPendingSession] = useState<AccessTokenResponseDto | null>(null);

  useEffect(() => {
    if (!email || !emailChallengeId) {
      navigate(AUTH_EMAIL_PATH, { replace: true });
    }
  }, [email, emailChallengeId, navigate]);

  useEffect(() => {
    if (demo.status === "enabled") {
      setMasterPassword(demo.config.masterPassword);
    }
  }, [demo]);

  async function finishSession(session: AccessTokenResponseDto, openTwoFactor: boolean) {
    applyAccessTokenResponse(session);
    writeLastLoginMethodHint({ email, primary: "email" });
    clearPendingVaultBundle();
    if (await completeExtensionAuthHandoffIfPending()) {
      return;
    }
    if (openTwoFactor) {
      const search = popupQuerySearch("", buildPopupQueryValue(SETTINGS_POPUP_ID, "twoFactor"));
      navigate(`${ITEMS_PATH}${search}`, { replace: true });
      return;
    }
    const capsuleReturnUrl = consumeCapsuleReturnUrl();
    if (capsuleReturnUrl) {
      navigate(capsuleReturnUrl, { replace: true });
      return;
    }
    const core = createAuthenticatedCoreClient(session.access_token);
    await navigateAfterSession(core, navigate);
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!masterPassword || submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    const passwordForAutoUnlock = masterPassword;
    const pwd = new TextEncoder().encode(masterPassword);
    let loginKey: Uint8Array | null = null;
    try {
      await initCrypto();
      loginKey = await deriveLoginKey({ masterPasswordUtf8: pwd, email });
      const loginKeyB64 = bytesToBase64(loginKey);
      const res = await authClient.loginWithMasterPassword({
        email,
        loginKey: loginKeyB64,
      });
      if (res.nextStep === "two_factor") {
        // Keep the password in RAM through 2FA so a trusted device can unlock once.
        retainLoginMasterPasswordForAutoUnlock(passwordForAutoUnlock);
        setMasterPassword("");
        setTwoFactorAuthStateId(res.authStateId);
        writeLastLoginMethodHint({ email, primary: "email" });
        navigate(AUTH_TWO_FACTOR_PATH, { replace: true });
        return;
      }
      const dto = await authClient.completeLoginAfterEmailConfirm(res.authStateId, res.nextStep);
      retainLoginMasterPasswordForAutoUnlock(passwordForAutoUnlock);
      setMasterPassword("");
      // Status requires a trusted bound device; bind first, then decide (fail closed).
      const offer = await decideTotpEnrollmentOffer(dto.access_token, dto.user_id);
      if (offer === "skip") {
        await finishSession(dto, false);
        return;
      }
      setPendingSession(dto);
    } catch (err) {
      clearLoginMasterPasswordForAutoUnlock();
      setError(t(loginErrorKey(err)));
    } finally {
      wipeBytes(pwd);
      if (loginKey) {
        wipeBytes(loginKey);
      }
      setSubmitting(false);
    }
  }

  if (pendingSession) {
    return (
      <AppShellLayout
        title={t("auth.masterPassword.totpOfferTitle")}
        description={t("auth.masterPassword.totpOfferBody")}
        logo={<OkkeyLogoMark className="h-[60px] w-[61px]" />}
      >
        <div className="flex w-full flex-col gap-3">
          <Button
            type="button"
            variant="default"
            className="w-full"
            onClick={() => void finishSession(pendingSession, true)}
          >
            {t("auth.masterPassword.totpOfferEnable")}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => void finishSession(pendingSession, false)}
          >
            {t("auth.masterPassword.totpOfferSkip")}
          </Button>
        </div>
      </AppShellLayout>
    );
  }

  return (
    <AppShellLayout
      title={t("auth.masterPassword.title")}
      description={t("auth.masterPassword.descriptionWithEmail")}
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
          <div className="flex w-full items-center gap-2">
            <label
              htmlFor="auth-master-password"
              className="min-w-0 flex-1 okkey-small font-medium text-copy-primary"
            >
              {t("auth.masterPassword.label")}
            </label>
            <Link
              to={AUTH_OTP_PATH}
              className="okkey-small shrink-0 text-copy-secondary underline decoration-solid underline-offset-2 hover:text-copy-primary"
            >
              {t("auth.masterPassword.useEmailCode")}
            </Link>
          </div>
          <Input
            id="auth-master-password"
            name="master-password"
            type="password"
            autoComplete="current-password"
            value={masterPassword}
            onChange={(event) => {
              if (demoEnabled) {
                return;
              }
              setMasterPassword(event.target.value);
            }}
            disabled={demoEnabled}
          />
        </div>
        <Button
          type="submit"
          variant="default"
          className="w-full"
          disabled={submitting || masterPassword.length === 0}
        >
          {t("auth.masterPassword.submit")}
        </Button>
        <p className="text-center">
          <button
            type="button"
            className="okkey-small text-copy-secondary underline decoration-solid underline-offset-2 hover:text-copy-primary"
            onClick={() => {
              clearEmailLoginFlow();
              navigate(AUTH_EMAIL_PATH, { replace: true });
            }}
          >
            {t("auth.otp.differentEmail")}
          </button>
        </p>
      </form>
      <DemoModeAlert />
    </AppShellLayout>
  );
}
