import { ApiRequestError } from "@okkey/api";
import {
  buildRegistrationCryptoArtifacts,
  deriveLoginKey,
  generateRecoverySecret,
  initCrypto,
  registrationArtifactsToWire,
  wipeBytes,
  recoveryPossessionPublicKey,
  wrapVaultKeyWithRecoverySecret,
} from "@okkey/crypto";
import {
  MASTER_PASSWORD_POLICY_VERSION,
  MIN_MASTER_PASSWORD_LENGTH,
  masterPasswordMeetsNewPasswordPolicy,
  type RegisterCompleteRequestDto,
  type ServerMailSettingsResponseDto,
  type SmtpTlsMode,
} from "@okkey/types";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  cn,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsFieldRow,
  Spinner,
} from "@okkey/ui";
import { clearSplitKeyShareWrapKey, persistSplitKeyShareWrapKey } from "@okkey/vault";
import { Check, Copy, Download } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type SVGProps } from "react";
import { flushSync } from "react-dom";
import { Navigate, useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { createAuthenticatedCoreClient } from "../../api/client";
import AppShellLayout from "../../components/app-shell/AppShellLayout";
import OkkeyLogoMark from "../../components/app-shell/OkkeyLogoMark";
import { downloadRecoveryKeyPdf } from "../../components/settings/recoveryKeyPdf";
import { RecoveryInfoTriangleIcon } from "../../components/settings/RecoveryInfoTriangleIcon";
import WorkspaceLogoTile from "../../components/workspace/WorkspaceLogoTile";
import WorkspaceTileColorPicker from "../../components/workspace/settings/WorkspaceTileColorPicker";
import { DEFAULT_WORKSPACE_TILE_COLOR } from "../../components/workspace/settings/workspaceSettingsCatalog";
import { UploadIcon } from "../../components/workspace/settings/workspaceSettingsIcons";
import { useAuthVault } from "../../auth/AuthVaultContext";
import { assertWorkspaceLogoImage, commitWorkspaceLogoReplacement } from "../../workspace/logoImage";
import { bytesToBase64 } from "../../auth/base64";
import { clientAppVersion, parseClientBrowserEnvironment } from "../../auth/browserEnvironment";
import { getOrCreateDeviceFingerprint } from "../../auth/deviceFingerprint";
import { ensureDeviceSigningPublicKey } from "../../auth/deviceSigningKey";
import { finalizePendingVaultBundle } from "../../auth/localVaultBundle";
import { publishX25519IdentityAfterRegistration } from "../../auth/publishX25519AfterRegistration";
import { buildRegistrationX25519Attestation } from "../../auth/registrationX25519Attestation";
import { writeLastLoginMethodHint } from "../../auth/loginMethodStorage";
import { writeStoredCurrentWorkspaceId } from "../../auth/workspaceStorage";
import { useLocale } from "../../locale/LocaleContext";
import { AUTH_EMAIL_PATH } from "../../routes/paths";
import {
  createSetupApiClient,
  type SetupSmtpProviderDto,
} from "../../setup/setupApi";
import { SETUP_CODE_LENGTH, SetupCodeInput } from "./SetupCodeInput";
import SetupInviteEmailsTagsInput, {
  type SetupInviteEmailsTagsInputHandle,
} from "./SetupInviteEmailsTagsInput";
import {
  SETUP_WIZARD_NAV_STEPS,
  SetupWizardShell,
  type SetupWizardNavStep,
} from "./SetupWizardShell";
import { setupCodeErrorKind } from "./setupCodeErrors";
import { setupFinishLockPath } from "./setupFinishLockPath";
import { applySetupMailProvider } from "./setupMailProvider";
import { wizardStepAfterRecoveryEnroll } from "./setupWizardRecoveryEnroll";
import { smtpTestErrorKind, smtpTestErrorMessageKey } from "@/lib/smtpTestErrors";
import {
  capturePendingLogoForFinish,
  runSetupLogoUpload,
  setupLogoUploadDecision,
  shouldWipeLogoMaterialsOnUnmount,
} from "./setupLogoUpload";

/** Same practical check as setup API `isValidEmail` / invite tags. */
function isValidOwnerEmail(email: string): boolean {
  const trimmed = email.trim();
  return trimmed.length > 0 && trimmed.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

function isValidSmtpPort(port: string): boolean {
  const trimmed = port.trim();
  if (!trimmed) {
    return false;
  }
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/** Destructive chrome for required-field errors (blur / submit). */
function inputErrorClassName(show: boolean): string | undefined {
  return show
    ? "border-destructive shadow-[0_0_0_2px_hsl(var(--destructive)_/_0.4)] focus-visible:ring-0"
    : undefined;
}

type MailTestRequiredField = "smtpHost" | "smtpPort" | "emailFrom" | "testRecipient";

type MailTestFieldErrors = Record<MailTestRequiredField, boolean>;

const EMPTY_MAIL_TEST_FIELD_ERRORS: MailTestFieldErrors = {
  smtpHost: false,
  smtpPort: false,
  emailFrom: false,
  testRecipient: false,
};

type WizardStep =
  | "code"
  | "mail"
  | "server"
  | "owner"
  | "password"
  | "enrolling"
  | "enrollFailed"
  | "registerFailed"
  | "recovery"
  | "finishing";

function navStepIndex(step: WizardStep): number {
  if (step === "code") {
    return -1;
  }
  if (
    step === "finishing" ||
    step === "enrolling" ||
    step === "enrollFailed" ||
    step === "registerFailed"
  ) {
    return SETUP_WIZARD_NAV_STEPS.indexOf(step === "registerFailed" ? "password" : "recovery");
  }
  return SETUP_WIZARD_NAV_STEPS.indexOf(step as SetupWizardNavStep);
}

const TLS_MODES: SmtpTlsMode[] = ["none", "starttls", "tls"];
const TEST_EMAIL_TIMEOUT_SECONDS = 30;
const TEST_EMAIL_CLIENT_TIMEOUT_MS = TEST_EMAIL_TIMEOUT_SECONDS * 1000 + 1_500;
const RECOVERY_COPY_SUCCESS_MS = 3000;

function FieldDivider() {
  return <div className="my-4 border-t border-border" aria-hidden />;
}

function RequirementCheckIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function RequirementCrossIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

export default function SetupWizardPage() {
  const { t, locale } = useLocale();
  const navigate = useNavigate();
  const {
    authClient,
    applyAccessTokenResponse,
    lockVault,
    updateLocalProfile,
    setRegistrationAuthStateId,
    clearEmailLoginFlow,
    saveVaultBundle,
  } = useAuthVault();

  const setupApi = useMemo(() => createSetupApiClient(), []);
  const [statusLoading, setStatusLoading] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [step, setStep] = useState<WizardStep>("code");
  const [setupToken, setSetupToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [code, setCode] = useState("");
  const [codeResetKey, setCodeResetKey] = useState(0);

  const [providers, setProviders] = useState<SetupSmtpProviderDto[]>([]);
  const [providerId, setProviderId] = useState("custom");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpTlsMode, setSmtpTlsMode] = useState<SmtpTlsMode>("starttls");
  const [smtpUsername, setSmtpUsername] = useState("");
  const [usernamePlaceholder, setUsernamePlaceholder] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [emailFrom, setEmailFrom] = useState("");
  const [testRecipient, setTestRecipient] = useState("");
  const [smtpActive, setSmtpActive] = useState(false);
  const [passwordSet, setPasswordSet] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testSecondsLeft, setTestSecondsLeft] = useState(TEST_EMAIL_TIMEOUT_SECONDS);
  const [testFailedMessage, setTestFailedMessage] = useState<string | null>(null);
  const [mailTestFieldErrors, setMailTestFieldErrors] = useState<MailTestFieldErrors>(
    EMPTY_MAIL_TEST_FIELD_ERRORS,
  );

  const [publicAppUrl, setPublicAppUrl] = useState("");

  const [ownerEmail, setOwnerEmail] = useState("");
  /** Show email field error chrome after blur with an invalid value; cleared on focus. */
  const [ownerEmailShowError, setOwnerEmailShowError] = useState(false);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [tileColor, setTileColor] = useState(DEFAULT_WORKSPACE_TILE_COLOR);
  const [inviteEmails, setInviteEmails] = useState<string[]>([]);
  const inviteEmailsInputRef = useRef<SetupInviteEmailsTagsInputHandle>(null);
  const inviteEmailsRef = useRef<string[]>([]);
  inviteEmailsRef.current = inviteEmails;

  /** Commit any in-progress invite draft before the Workspace step unmounts. */
  function flushInviteEmails(): string[] {
    const flushed = inviteEmailsInputRef.current?.flush() ?? inviteEmailsRef.current;
    inviteEmailsRef.current = flushed;
    setInviteEmails(flushed);
    return flushed;
  }
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [logoFileName, setLogoFileName] = useState<string | null>(null);
  const logoPlaintextRef = useRef<Uint8Array | null>(null);
  const logoVaultKeyRef = useRef<Uint8Array | null>(null);
  const logoFileInputRef = useRef<HTMLInputElement | null>(null);
  const [authStateId, setAuthStateId] = useState<string | null>(null);
  /** Incomplete-setup resume: skip password/recovery; finish does not mint a session. */
  const [resumeMode, setResumeMode] = useState(false);

  const [masterPassword, setMasterPassword] = useState("");
  const [repeatMasterPassword, setRepeatMasterPassword] = useState("");
  const masterPasswordRef = useRef("");
  const [recoverySecret, setRecoverySecret] = useState<string | null>(null);
  const [recoveryExported, setRecoveryExported] = useState(false);
  const [recoveryCopied, setRecoveryCopied] = useState(false);
  const recoveryAckedRef = useRef(false);
  const recoveryAckInFlightRef = useRef<Promise<void> | null>(null);
  const recoveryCopyResetTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [postRegAccessToken, setPostRegAccessToken] = useState<string | null>(null);
  const vaultKeyPendingEnrollRef = useRef<Uint8Array | null>(null);
  /** True while finish holds logo materials across GuestAuthOnly unmount after session apply. */
  const finishInFlightRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const status = await setupApi.getStatus();
        if (cancelled) {
          return;
        }
        setSetupRequired(status.required);
      } catch {
        if (!cancelled) {
          setSetupRequired(false);
        }
      } finally {
        if (!cancelled) {
          setStatusLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setupApi]);

  // Secrets/refs must not share a cleanup effect with logoPreviewUrl — changing the
  // preview (or Strict Mode remount) would wipe logoVaultKeyRef before finish upload.
  // Skip logo wipe while finish is in flight: flushSync(session) unmounts this page via
  // GuestAuthOnly before the upload runs; materials are captured into locals first.
  useEffect(() => {
    return () => {
      if (recoveryCopyResetTimeoutRef.current) {
        clearTimeout(recoveryCopyResetTimeoutRef.current);
      }
      if (vaultKeyPendingEnrollRef.current) {
        wipeBytes(vaultKeyPendingEnrollRef.current);
        vaultKeyPendingEnrollRef.current = null;
      }
      if (shouldWipeLogoMaterialsOnUnmount(finishInFlightRef.current) && logoVaultKeyRef.current) {
        wipeBytes(logoVaultKeyRef.current);
        logoVaultKeyRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (logoPreviewUrl) {
        URL.revokeObjectURL(logoPreviewUrl);
      }
    };
  }, [logoPreviewUrl]);

  function clearPendingLogo() {
    logoPlaintextRef.current = null;
    setLogoFileName(null);
    setLogoPreviewUrl((prev) => {
      if (prev) {
        URL.revokeObjectURL(prev);
      }
      return null;
    });
  }

  function wipeLogoVaultKey() {
    if (logoVaultKeyRef.current) {
      wipeBytes(logoVaultKeyRef.current);
      logoVaultKeyRef.current = null;
    }
  }

  async function handleLogoFileSelected(file: File) {
    try {
      const plaintext = new Uint8Array(await file.arrayBuffer());
      assertWorkspaceLogoImage(plaintext);
      logoPlaintextRef.current = plaintext;
      setLogoFileName(file.name);
      setLogoPreviewUrl((prev) => {
        if (prev) {
          URL.revokeObjectURL(prev);
        }
        return URL.createObjectURL(file);
      });
      setError(null);
    } catch {
      clearPendingLogo();
      setError(t("web.setupWizard.logoInvalid"));
    }
  }

  useEffect(() => {
    if (!testing) {
      setTestSecondsLeft(TEST_EMAIL_TIMEOUT_SECONDS);
      return;
    }
    setTestSecondsLeft(TEST_EMAIL_TIMEOUT_SECONDS);
    const intervalId = window.setInterval(() => {
      setTestSecondsLeft((prev) => (prev <= 0 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [testing]);

  function applyMailSettings(settings: ServerMailSettingsResponseDto) {
    setSmtpHost(settings.smtp_host ?? "");
    setSmtpPort(settings.smtp_port == null ? "" : String(settings.smtp_port));
    setSmtpTlsMode(settings.smtp_tls_mode ?? "starttls");
    setSmtpUsername(settings.smtp_username ?? "");
    setEmailFrom(settings.email_from ?? "");
    setPasswordSet(settings.password_set);
    setSmtpActive(settings.smtp_active);
    if (settings.public_app_url) {
      setPublicAppUrl(settings.public_app_url);
    }
  }

  function mailPatch() {
    const trimmedPort = smtpPort.trim();
    const parsedPort = trimmedPort ? Number(trimmedPort) : null;
    return {
      smtp_host: smtpHost.trim(),
      smtp_port:
        trimmedPort && Number.isInteger(parsedPort) && parsedPort! >= 1 && parsedPort! <= 65535
          ? parsedPort
          : null,
      smtp_tls_mode: smtpTlsMode,
      smtp_username: smtpUsername.trim(),
      email_from: emailFrom.trim(),
      public_app_url: publicAppUrl.trim(),
      ...(smtpPassword.trim() ? { password: smtpPassword.trim() } : {}),
    };
  }

  async function handleVerifyCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await setupApi.verifyCode(code.trim());
      setSetupToken(result.setup_token);
      const [mail, providerList, instance] = await Promise.all([
        setupApi.getMailSettings(result.setup_token),
        setupApi.listSmtpProviders(),
        setupApi.getInstance(result.setup_token),
      ]);
      applyMailSettings(mail);
      setProviders(providerList.providers);
      setPublicAppUrl(instance.public_app_url || mail.public_app_url || "");
      setStep("mail");
    } catch (err) {
      const kind = setupCodeErrorKind(err);
      if (kind === "invalid") {
        setError(t("auth.setup.errorInvalidCode"));
        setCodeResetKey((value) => value + 1);
        setCode("");
      } else if (kind === "locked") {
        setError(t("auth.setup.errorLocked"));
        setCodeResetKey((value) => value + 1);
        setCode("");
      } else {
        setError(t("auth.setup.errorGeneric"));
      }
    } finally {
      setBusy(false);
    }
  }

  function applyProvider(id: string) {
    const next = applySetupMailProvider(
      {
        providerId,
        smtpHost,
        smtpPort,
        smtpTlsMode,
        smtpUsername,
        usernamePlaceholder,
      },
      id,
      providers,
    );
    setProviderId(next.providerId);
    setSmtpHost(next.smtpHost);
    setSmtpPort(next.smtpPort);
    setSmtpTlsMode(next.smtpTlsMode);
    setSmtpUsername(next.smtpUsername);
    setUsernamePlaceholder(next.usernamePlaceholder);
  }

  function clearMailTestFieldError(field: MailTestRequiredField) {
    setMailTestFieldErrors((prev) => (prev[field] ? { ...prev, [field]: false } : prev));
  }

  function collectMailTestFieldErrors(): MailTestFieldErrors {
    return {
      smtpHost: !smtpHost.trim(),
      smtpPort: !isValidSmtpPort(smtpPort),
      emailFrom: !isValidOwnerEmail(emailFrom),
      testRecipient: !isValidOwnerEmail(testRecipient),
    };
  }

  async function handleTestEmail() {
    if (!setupToken || testing || busy) {
      return;
    }
    const fieldErrors = collectMailTestFieldErrors();
    const hasFieldErrors = Object.values(fieldErrors).some(Boolean);
    if (hasFieldErrors) {
      setMailTestFieldErrors(fieldErrors);
      setTestFailedMessage(null);
      return;
    }
    const recipient = testRecipient.trim();
    setMailTestFieldErrors(EMPTY_MAIL_TEST_FIELD_ERRORS);
    setTesting(true);
    setTestFailedMessage(null);
    let timedOut = false;
    let clientTimer: number | undefined;
    const request = setupApi.sendTestEmail(setupToken, {
      ...mailPatch(),
      recipient_email: recipient,
    });
    try {
      const updated = await Promise.race([
        request,
        new Promise<never>((_, reject) => {
          clientTimer = window.setTimeout(() => {
            timedOut = true;
            reject(new Error(t("web.workspaceSettings.serverMail.testTimeout")));
          }, TEST_EMAIL_CLIENT_TIMEOUT_MS);
        }),
      ]);
      applyMailSettings(updated);
      toast.success(t("web.workspaceSettings.serverMail.testSuccess"));
    } catch (err) {
      const message = timedOut
        ? t("web.workspaceSettings.serverMail.testTimeout")
        : t(smtpTestErrorMessageKey(smtpTestErrorKind(err)));
      setTestFailedMessage(message);
      if (timedOut) {
        void request.catch(() => undefined);
      }
    } finally {
      if (clientTimer !== undefined) {
        window.clearTimeout(clientTimer);
      }
      setTesting(false);
    }
  }

  async function handleSkipMail() {
    if (!setupToken) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await setupApi.skipMail(setupToken);
      applyMailSettings(updated);
      setStep("server");
    } catch {
      setError(t("auth.setup.errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  async function handleMailContinue() {
    if (!setupToken) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (!smtpActive) {
        await setupApi.updateMailSettings(setupToken, mailPatch());
      }
      setStep("server");
    } catch {
      setError(t("auth.setup.errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  async function handleServerContinue(e?: FormEvent) {
    e?.preventDefault();
    if (!setupToken) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await setupApi.updateInstance(setupToken, {
        public_app_url: publicAppUrl.trim(),
      });
      setStep("owner");
    } catch {
      setError(t("auth.setup.errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  async function handleOwnerContinue(e?: FormEvent) {
    e?.preventDefault();
    if (!setupToken) {
      return;
    }
    // Finish runs after this step is unmounted — commit draft addresses now.
    flushInviteEmails();
    const email = ownerEmail.trim();
    const name = firstName.trim();
    if (!isValidOwnerEmail(email) || !workspaceName.trim() || !name) {
      if (!isValidOwnerEmail(email)) {
        setError(t("auth.email.errorInvalidEmail"));
      }
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const begun = await setupApi.beginRegistration(setupToken, email);
      updateLocalProfile({
        email: begun.email,
        firstName: name,
        lastName: lastName.trim(),
      });
      if (!testRecipient.trim()) {
        setTestRecipient(begun.email);
      }
      if (begun.already_registered) {
        // Incomplete setup rebound: finish only; client must sign in normally (no session).
        setAuthStateId(null);
        setRegistrationAuthStateId(null);
        setResumeMode(true);
        setRecoveryExported(true);
        setRecoverySecret(null);
        setStep("recovery");
        return;
      }
      if (!begun.auth_state_id) {
        throw new Error("auth_state_id missing");
      }
      setAuthStateId(begun.auth_state_id);
      setRegistrationAuthStateId(begun.auth_state_id);
      setResumeMode(false);
      setStep("password");
    } catch (err) {
      if (err instanceof ApiRequestError) {
        const code = err.body.error;
        if (code === "INVALID_EMAIL") {
          setError(t("auth.email.errorInvalidEmail"));
          return;
        }
        if (code === "EMAIL_TAKEN") {
          setError(t("auth.registration.errorAlreadyRegistered"));
          return;
        }
      }
      setError(t("auth.setup.errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  async function enrollAccountRecoveryKey(vaultKey: Uint8Array, token: string): Promise<string> {
    const secret = await generateRecoverySecret();
    const secretBytes = new TextEncoder().encode(secret);
    const encryptedBlob = await wrapVaultKeyWithRecoverySecret(vaultKey, secretBytes);
    const possessionPublicKey = await recoveryPossessionPublicKey(secretBytes);
    wipeBytes(secretBytes);
    const core = createAuthenticatedCoreClient(token);
    await core.enrollAccountRecoveryKey({ encryptedBlob, possessionPublicKey });
    return secret;
  }

  async function runOwnerDeviceRegistration(registrationAuthStateId: string): Promise<void> {
    const pwd = new TextEncoder().encode(masterPassword);
    masterPasswordRef.current = masterPassword;
    try {
      await initCrypto();
      const material = await buildRegistrationCryptoArtifacts(pwd);
      const wire = registrationArtifactsToWire(material);
      saveVaultBundle({
        server_key_share_b64: wire.server_key_share,
        device_share_b64: bytesToBase64(material.wrappedDeviceShare),
        password_kdf_salt_b64: wire.password_kdf_salt,
        password_kdf_params_version: wire.password_kdf_params_version,
        encrypted_private_key: wire.encrypted_private_key,
      });
      await persistSplitKeyShareWrapKey("pending", material.shareWrap);
      const devicePublicKeyB64 = await ensureDeviceSigningPublicKey();
      let loginKeyB64: string | undefined;
      const email = ownerEmail.trim();
      if (email) {
        const loginKey = await deriveLoginKey({
          masterPasswordUtf8: pwd,
          email,
        });
        try {
          loginKeyB64 = bytesToBase64(loginKey);
        } finally {
          wipeBytes(loginKey);
        }
      }
      const personalWorkspaceName = workspaceName.trim() || t("auth.registration.personalWorkspaceName");
      const personalVaultName = t("web.workspaceSettings.vaults.personal.title");
      const browserEnv = parseClientBrowserEnvironment(navigator.userAgent ?? "");
      // Signed attestation lets the API store the X25519 key at INSERT.
      const x25519Attestation = await buildRegistrationX25519Attestation({
        vaultKey: material.vaultKey,
        encryptedPrivateKeyPayload: wire.encrypted_private_key.payload,
        userPublicX25519KeyB64: wire.user_public_x25519_key,
      });
      const body: RegisterCompleteRequestDto = {
        auth_state_id: registrationAuthStateId,
        ...(x25519Attestation ?? {}),
        user_public_key: wire.user_public_key,
        user_public_pq_key: wire.user_public_pq_key,
        user_public_mldsa_key: wire.user_public_mldsa_key,
        user_public_x25519_key: wire.user_public_x25519_key,
        encrypted_private_key: wire.encrypted_private_key,
        server_key_share: wire.server_key_share,
        password_kdf_salt: wire.password_kdf_salt,
        password_kdf_params_version: wire.password_kdf_params_version,
        master_password_policy_version: MASTER_PASSWORD_POLICY_VERSION,
        device_public_key: devicePublicKeyB64,
        device_share: bytesToBase64(material.wrappedDeviceShare),
        device_fingerprint: getOrCreateDeviceFingerprint(),
        device_name: browserEnv.deviceName,
        personal_workspace_name: personalWorkspaceName,
        personal_vault_name: personalVaultName,
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        locale,
        ...(loginKeyB64 ? { login_key: loginKeyB64 } : {}),
        platform: browserEnv.platform,
        os_name: browserEnv.osName,
        os_version: browserEnv.osVersion,
        app_version: clientAppVersion(),
        client_type: browserEnv.clientType,
        user_agent: browserEnv.userAgent,
        metadata: { crypto_capable: true },
      };
      const reg = await authClient.completeRegistration(body);
      if (!reg.access_token?.trim()) {
        throw new Error("registration bootstrap token missing");
      }
      setPostRegAccessToken(reg.access_token);
      finalizePendingVaultBundle(reg.user_id);
      await persistSplitKeyShareWrapKey(reg.user_id, material.shareWrap);
      await clearSplitKeyShareWrapKey("pending");
      clearEmailLoginFlow();
      writeLastLoginMethodHint({ email, primary: "email" });
      vaultKeyPendingEnrollRef.current = material.vaultKey;
      if (logoPlaintextRef.current) {
        if (logoVaultKeyRef.current) {
          wipeBytes(logoVaultKeyRef.current);
        }
        // Keep a copy for optional logo upload after finish issues a full session.
        logoVaultKeyRef.current = material.vaultKey.slice();
      }
      wipeBytes(pwd);
      wipeBytes(material.serverKeyShare);
      wipeBytes(material.deviceShare);
      wipeBytes(material.shareWrap.ed25519Seed);
      wipeBytes(material.shareWrap.x25519Secret);
      wipeBytes(material.shareWrap.mlkemDecapsulationKey);

      try {
        await publishX25519IdentityAfterRegistration({
          userId: reg.user_id,
          vaultKey: material.vaultKey,
          accessToken: reg.access_token,
        });
      } catch {
        /* Unlock will retry via ensureX25519IdentityOnUnlock. */
      }

      // Device/user registration succeeded; recovery enroll is required before finish.
      // On failure stay on a blocking step with Try again (do not skip enroll).
      setStep("enrolling");
      setError(null);
      try {
        const secret = await enrollAccountRecoveryKey(material.vaultKey, reg.access_token);
        wipeBytes(material.vaultKey);
        vaultKeyPendingEnrollRef.current = null;
        setRecoverySecret(secret);
        setStep(wizardStepAfterRecoveryEnroll(true));
      } catch (enrollErr) {
        if (import.meta.env.DEV) {
          console.error("[setup/register/recovery-enroll]", enrollErr);
        }
        setError(t("web.setupWizard.deviceRegistration.error"));
        setStep(wizardStepAfterRecoveryEnroll(false));
      }
    } catch (err) {
      wipeBytes(pwd);
      if (import.meta.env.DEV) {
        console.error("[setup/register]", err);
      }
      setError(t("web.setupWizard.deviceRegistration.error"));
      setStep("registerFailed");
    }
  }

  async function handlePasswordSubmit(e?: FormEvent) {
    e?.preventDefault();
    if (!authStateId || busy) {
      return;
    }
    if (masterPassword !== repeatMasterPassword) {
      setError(t("auth.registration.reqPasswordsMatch"));
      return;
    }
    if (!masterPasswordMeetsNewPasswordPolicy(masterPassword)) {
      setError(t("auth.registration.reqPasswordLength", { min: MIN_MASTER_PASSWORD_LENGTH }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await runOwnerDeviceRegistration(authStateId);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Retry after a failed owner/device registration step.
   * - If completeRegistration already succeeded: re-run recovery enroll only
   *   (in-memory vault key + bootstrap token; never web storage).
   * - Otherwise: mint a fresh auth_state via beginRegistration (do not reuse a
   *   consumed/expired one-time token) and re-run device registration.
   */
  async function retryDeviceRegistration() {
    if (busy) {
      return;
    }
    const vaultKey = vaultKeyPendingEnrollRef.current;
    const token = postRegAccessToken;
    if (vaultKey && token) {
      setBusy(true);
      setError(null);
      setStep("enrolling");
      try {
        const secret = await enrollAccountRecoveryKey(vaultKey, token);
        wipeBytes(vaultKey);
        vaultKeyPendingEnrollRef.current = null;
        setRecoverySecret(secret);
        setStep(wizardStepAfterRecoveryEnroll(true));
      } catch (enrollErr) {
        if (import.meta.env.DEV) {
          console.error("[setup/register/device-registration-retry]", enrollErr);
        }
        setError(t("web.setupWizard.deviceRegistration.error"));
        setStep(wizardStepAfterRecoveryEnroll(false));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!setupToken || !ownerEmail.trim()) {
      setError(t("web.setupWizard.deviceRegistration.error"));
      setStep("registerFailed");
      return;
    }
    if (masterPassword !== repeatMasterPassword) {
      setError(t("auth.registration.reqPasswordsMatch"));
      setStep("password");
      return;
    }
    if (!masterPasswordMeetsNewPasswordPolicy(masterPassword)) {
      setError(t("auth.registration.reqPasswordLength", { min: MIN_MASTER_PASSWORD_LENGTH }));
      setStep("password");
      return;
    }

    setBusy(true);
    setError(null);
    setStep("enrolling");
    try {
      // Fresh auth_state — never reuse a consumed/expired one-time registration token.
      const begun = await setupApi.beginRegistration(setupToken, ownerEmail.trim());
      if (begun.already_registered) {
        setAuthStateId(null);
        setRegistrationAuthStateId(null);
        setResumeMode(true);
        setRecoveryExported(true);
        setRecoverySecret(null);
        setStep("recovery");
        return;
      }
      if (!begun.auth_state_id) {
        throw new Error("auth_state_id missing");
      }
      setAuthStateId(begun.auth_state_id);
      setRegistrationAuthStateId(begun.auth_state_id);
      await runOwnerDeviceRegistration(begun.auth_state_id);
    } catch (err) {
      if (import.meta.env.DEV) {
        console.error("[setup/register/device-registration-retry]", err);
      }
      setError(t("web.setupWizard.deviceRegistration.error"));
      setStep("registerFailed");
    } finally {
      setBusy(false);
    }
  }

  async function ackRecoveryKeyExport(): Promise<void> {
    if (recoveryAckedRef.current || recoveryExported) {
      return;
    }
    if (recoveryAckInFlightRef.current) {
      return recoveryAckInFlightRef.current;
    }
    const token = postRegAccessToken;
    if (!token) {
      throw new Error("missing access token for recovery key export ack");
    }
    const run = (async () => {
      const core = createAuthenticatedCoreClient(token);
      await core.ackAccountRecoveryKeyExport();
      recoveryAckedRef.current = true;
    })();
    recoveryAckInFlightRef.current = run;
    try {
      await run;
    } finally {
      recoveryAckInFlightRef.current = null;
    }
  }

  async function handleRecoveryCopy() {
    if (!recoverySecret) {
      return;
    }
    try {
      await navigator.clipboard.writeText(recoverySecret);
      await ackRecoveryKeyExport();
      setRecoveryExported(true);
      setRecoveryCopied(true);
      if (recoveryCopyResetTimeoutRef.current) {
        clearTimeout(recoveryCopyResetTimeoutRef.current);
      }
      recoveryCopyResetTimeoutRef.current = setTimeout(() => {
        setRecoveryCopied(false);
        recoveryCopyResetTimeoutRef.current = null;
      }, RECOVERY_COPY_SUCCESS_MS);
      toast.success(t("web.keyForm.copied"));
    } catch {
      setError(t("web.settingsPopup.recovery.error.copyFailed"));
    }
  }

  async function handleRecoveryDownload() {
    if (!recoverySecret) {
      return;
    }
    const toastId = toast.loading(t("web.settingsPopup.recovery.key.creatingPdf"));
    try {
      await downloadRecoveryKeyPdf(recoverySecret, {
        title: t("auth.registration.recovery.pdfTitle"),
        description: t("auth.registration.recovery.pdfDescription"),
      });
      await ackRecoveryKeyExport();
      setRecoveryExported(true);
    } catch {
      setError(t("web.settingsPopup.recovery.error.generic"));
    } finally {
      toast.dismiss(toastId);
    }
  }

  async function handleFinish() {
    if (!setupToken || !recoveryExported || busy) {
      return;
    }
    setBusy(true);
    setStep("finishing");
    setError(null);
    finishInFlightRef.current = true;
    let pendingLogo = capturePendingLogoForFinish({
      vaultKey: null,
      plaintext: null,
    });
    try {
      // Prefer the ref: the tags input is unmounted on later steps, but Continue
      // / sidebar nav flushes drafts into inviteEmailsRef before leaving Workspace.
      const invitations = inviteEmailsRef.current
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean)
        .map((email) => ({ email, role_builtin_id: "user" as const }));
      const finished = await setupApi.finish(setupToken, {
        workspace_name: workspaceName.trim(),
        tile_color: tileColor,
        invitations,
        // Leave personal-data bootstrap for the first-sign-in product tour.
        dismiss_personal_data_bootstrap: false,
      });
      // When mail was skipped, invites stay pending for Members (copy link / later SMTP).
      if (invitations.length > 0 && !smtpActive) {
        toast.success(t("web.workspaceSettings.members.invite.savedPendingDelivery"));
      }

      // Snapshot + detach refs before session apply: GuestAuthOnly unmounts /setup on bearer.
      pendingLogo = capturePendingLogoForFinish({
        vaultKey: logoVaultKeyRef.current,
        plaintext: logoPlaintextRef.current,
      });
      logoVaultKeyRef.current = null;
      logoPlaintextRef.current = null;
      setLogoFileName(null);
      setLogoPreviewUrl((prev) => {
        if (prev) {
          URL.revokeObjectURL(prev);
        }
        return null;
      });

      // Resume: complete setup only — never apply a session; go to normal sign-in.
      const accessToken = finished.access_token;
      const expiresAt = finished.expires_at;
      if (resumeMode || finished.sign_in_required || !accessToken || !expiresAt) {
        if (pendingLogo.vaultKey) {
          wipeBytes(pendingLogo.vaultKey);
        }
        masterPasswordRef.current = "";
        setMasterPassword("");
        setRepeatMasterPassword("");
        setRegistrationAuthStateId(null);
        setPostRegAccessToken(null);
        setSetupToken(null);
        if (pendingLogo.hadPendingLogo) {
          toast.error(t("web.setupWizard.resumeLogoSkipped"));
        }
        toast.success(t("web.setupWizard.resumeSignInRequired"));
        navigate(AUTH_EMAIL_PATH, { replace: true });
        return;
      }

      flushSync(() => {
        applyAccessTokenResponse({
          access_token: accessToken,
          expires_at: expiresAt,
          user_id: finished.user_id,
          token_type: "Bearer",
        });
      });
      writeStoredCurrentWorkspaceId(finished.user_id, finished.workspace_id);
      setRegistrationAuthStateId(null);
      setPostRegAccessToken(null);
      // Drop master password and any in-memory unlock/session vault key so the lock
      // screen is a real lock (secrets stay out of localStorage / sessionStorage).
      masterPasswordRef.current = "";
      setMasterPassword("");
      setRepeatMasterPassword("");
      if (vaultKeyPendingEnrollRef.current) {
        wipeBytes(vaultKeyPendingEnrollRef.current);
        vaultKeyPendingEnrollRef.current = null;
      }
      lockVault();
      // Use captured locals — page may already be unmounted; refs were detached above.
      // Logo encrypt uses the registration vault-key copy only; do not unlock the vault.
      const logoDecision = setupLogoUploadDecision({
        hadPendingLogo: pendingLogo.hadPendingLogo,
        hasVaultKey: Boolean(pendingLogo.vaultKey),
        hasPlaintext: Boolean(pendingLogo.plaintext),
      });
      const logoOutcome = await runSetupLogoUpload({
        decision: logoDecision,
        vaultKey: pendingLogo.vaultKey,
        plaintext: pendingLogo.plaintext,
        upload: async (vaultKey, plaintext) => {
          const { encryptWorkspaceLogo } = await import("../../workspace/workspaceKeyClient");
          const core = createAuthenticatedCoreClient(accessToken);
          const ciphertext = await encryptWorkspaceLogo({
            core,
            workspaceId: finished.workspace_id,
            vaultKey,
            userId: finished.user_id,
            plaintext,
          });
          await commitWorkspaceLogoReplacement({
            ciphertext,
            putCiphertext: async (body) => {
              await core.putWorkspaceLogo(finished.workspace_id, body);
            },
            deleteLegacy: null,
          });
        },
      });
      if (pendingLogo.vaultKey) {
        wipeBytes(pendingLogo.vaultKey);
      }
      if (logoOutcome === "failed") {
        toast.error(t("web.setupWizard.logoUploadFailed"));
      }
      // Teach that the vault opens with the master password — existing unlock screen.
      navigate(setupFinishLockPath(finished.workspace_id), { replace: true });
    } catch (err) {
      if (import.meta.env.DEV) {
        console.error("[setup/finish]", err);
      }
      if (pendingLogo.vaultKey) {
        wipeBytes(pendingLogo.vaultKey);
      }
      setError(t("auth.setup.errorGeneric"));
      setStep("recovery");
    } finally {
      finishInFlightRef.current = false;
      setBusy(false);
    }
  }

  if (statusLoading) {
    return (
      <AppShellLayout title={t("auth.setup.title")} busy>
        <Spinner aria-label={t("auth.setup.redirecting")} />
      </AppShellLayout>
    );
  }

  if (!setupRequired && step === "code") {
    return <Navigate to={AUTH_EMAIL_PATH} replace />;
  }

  const title =
    step === "mail"
      ? t("web.setupWizard.mailTitle")
      : step === "server"
        ? t("web.setupWizard.serverTitle")
        : step === "owner"
          ? t("web.setupWizard.ownerTitle")
          : step === "password"
            ? t("web.setupWizard.passwordTitle")
            : step === "enrolling" || step === "enrollFailed" || step === "registerFailed"
              ? t("web.setupWizard.step.password.title")
              : step === "recovery" || step === "finishing"
                ? resumeMode
                  ? t("web.setupWizard.resumeFinishTitle")
                  : t("auth.registration.recovery.title")
                : t("auth.setup.title");

  const description =
    step === "mail"
      ? t("web.setupWizard.mailDescription")
      : step === "server"
        ? t("web.setupWizard.serverDescription")
        : step === "owner"
          ? t("web.setupWizard.ownerDescription")
          : step === "password"
            ? t("web.setupWizard.passwordDescription")
            : step === "enrollFailed" || step === "registerFailed"
              ? t("web.setupWizard.deviceRegistration.error")
              : step === "code"
                ? t("auth.setup.description")
                : step === "recovery" && resumeMode
                  ? t("web.setupWizard.resumeFinishHint")
                  : undefined;

  const codeComplete = code.replace(/-/g, "").length >= SETUP_CODE_LENGTH;

  // Setup-code gate: same auth shell + multi-cell input pattern as Auth TOTP.
  if (step === "code") {
    return (
      <AppShellLayout
        title={t("auth.setup.title")}
        description={t("auth.setup.description")}
        logo={<OkkeyLogoMark className="h-[60px] w-[61px]" />}
      >
        <form onSubmit={handleVerifyCode} className="flex w-full flex-col gap-6" noValidate>
          {error ? (
            <Alert variant="error">
              <AlertTitle>{t("unlock.errorTitle")}</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex w-full flex-col gap-3">
            <label htmlFor="setup-code" className="okkey-small font-medium text-copy-primary">
              {t("auth.setup.codeLabel")}
            </label>
            <SetupCodeInput
              resetKey={codeResetKey}
              disabled={busy}
              onChange={setCode}
            />
          </div>
          <Button type="submit" className="w-full" disabled={busy || !codeComplete}>
            {t("auth.setup.submitCode")}
          </Button>
        </form>
      </AppShellLayout>
    );
  }

  const activeNavStep: SetupWizardNavStep =
    step === "finishing" || step === "enrolling" || step === "enrollFailed"
      ? "recovery"
      : step === "registerFailed"
        ? "password"
        : (step as SetupWizardNavStep);
  const reachableIndex = Math.max(0, navStepIndex(step));

  const stepBody = (
    <>
      {error ? (
        <Alert variant="error" className="mb-4">
          <AlertTitle>{t("unlock.errorTitle")}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {step === "finishing" || step === "enrolling" ? (
        <div className="flex w-full flex-col items-center gap-4 py-10" role="status" aria-busy="true">
          <Spinner
            aria-label={
              step === "enrolling"
                ? t("web.setupWizard.deviceRegistration.preparing")
                : t("auth.registration.recovery.preparing")
            }
          />
        </div>
      ) : null}

      {step === "enrollFailed" || step === "registerFailed" ? (
        <div data-testid="setup-device-registration-failed" />
      ) : null}

      {step === "mail" ? (
        <div className="flex flex-col" data-testid="setup-mail-step">
          <Alert
            variant={smtpActive ? "info" : "error"}
            className="mb-4"
            data-testid="setup-mail-status"
          >
            <AlertDescription>
              {smtpActive
                ? t("web.workspaceSettings.serverMail.statusActive")
                : t("web.workspaceSettings.serverMail.statusInactive")}
            </AlertDescription>
          </Alert>

          <SettingsFieldRow
            control={
              <Select value={providerId} onValueChange={applyProvider} disabled={busy || testing}>
                <SelectTrigger id="setup-mail-provider" className="h-9 w-full shrink-0 sm:w-[250px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {t(`web.setupWizard.provider.${p.id}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          >
            <label htmlFor="setup-mail-provider" className="text-sm font-medium text-foreground">
              {t("web.setupWizard.mailProvider")}
            </label>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-mail-host"
                className={cn(
                  "w-full shrink-0 sm:w-[250px]",
                  inputErrorClassName(mailTestFieldErrors.smtpHost),
                )}
                value={smtpHost}
                autoComplete="off"
                disabled={busy || testing}
                required
                aria-invalid={mailTestFieldErrors.smtpHost || undefined}
                onFocus={() => clearMailTestFieldError("smtpHost")}
                onChange={(e) => {
                  setSmtpHost(e.target.value);
                  if (e.target.value.trim()) {
                    clearMailTestFieldError("smtpHost");
                  }
                }}
              />
            }
          >
            <label htmlFor="setup-mail-host" className="text-sm font-medium text-foreground">
              {t("web.workspaceSettings.serverMail.smtpHost")}
            </label>
            <p className="text-sm text-muted-foreground">
              {t("web.workspaceSettings.serverMail.smtpHostDescription")}
            </p>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-mail-port"
                className={cn(
                  "w-full shrink-0 sm:w-[150px]",
                  inputErrorClassName(mailTestFieldErrors.smtpPort),
                )}
                inputMode="numeric"
                value={smtpPort}
                disabled={busy || testing}
                required
                aria-invalid={mailTestFieldErrors.smtpPort || undefined}
                onFocus={() => clearMailTestFieldError("smtpPort")}
                onChange={(e) => {
                  const next = e.target.value.replace(/[^\d]/g, "");
                  setSmtpPort(next);
                  if (isValidSmtpPort(next)) {
                    clearMailTestFieldError("smtpPort");
                  }
                }}
              />
            }
          >
            <label htmlFor="setup-mail-port" className="text-sm font-medium text-foreground">
              {t("web.workspaceSettings.serverMail.smtpPort")}
            </label>
            <p className="text-sm text-muted-foreground">
              {t("web.workspaceSettings.serverMail.smtpPortDescription")}
            </p>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Select
                value={smtpTlsMode}
                onValueChange={(v) => setSmtpTlsMode(v as SmtpTlsMode)}
                disabled={busy || testing}
              >
                <SelectTrigger id="setup-mail-tls" className="h-9 w-full shrink-0 sm:w-[150px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TLS_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {t(`web.workspaceSettings.serverMail.tls.${mode}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          >
            <label htmlFor="setup-mail-tls" className="text-sm font-medium text-foreground">
              {t("web.workspaceSettings.serverMail.tlsMode")}
            </label>
            <p className="text-sm text-muted-foreground">
              {t("web.workspaceSettings.serverMail.tlsModeDescription")}
            </p>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-mail-username"
                className="w-full shrink-0 sm:w-[250px]"
                value={smtpUsername}
                placeholder={usernamePlaceholder || undefined}
                autoComplete="username"
                disabled={busy || testing}
                onChange={(e) => setSmtpUsername(e.target.value)}
              />
            }
          >
            <label htmlFor="setup-mail-username" className="text-sm font-medium text-foreground">
              {t("web.workspaceSettings.serverMail.username")}
            </label>
            <p className="text-sm text-muted-foreground">
              {t("web.workspaceSettings.serverMail.usernameDescription")}
            </p>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-mail-password"
                type="password"
                className="w-full shrink-0 sm:w-[250px]"
                value={smtpPassword}
                placeholder={passwordSet ? "••••••••" : undefined}
                autoComplete="new-password"
                disabled={busy || testing}
                onChange={(e) => setSmtpPassword(e.target.value)}
              />
            }
          >
            <label htmlFor="setup-mail-password" className="text-sm font-medium text-foreground">
              {t("web.workspaceSettings.serverMail.password")}
            </label>
            <p className="text-sm text-muted-foreground">
              {t("web.workspaceSettings.serverMail.passwordDescription")}
            </p>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-mail-from"
                type="email"
                className={cn(
                  "w-full shrink-0 sm:w-[250px]",
                  inputErrorClassName(mailTestFieldErrors.emailFrom),
                )}
                value={emailFrom}
                placeholder="no-reply@example.com"
                autoComplete="off"
                disabled={busy || testing}
                required
                aria-invalid={mailTestFieldErrors.emailFrom || undefined}
                onFocus={() => clearMailTestFieldError("emailFrom")}
                onChange={(e) => {
                  setEmailFrom(e.target.value);
                  if (isValidOwnerEmail(e.target.value)) {
                    clearMailTestFieldError("emailFrom");
                  }
                }}
              />
            }
          >
            <label htmlFor="setup-mail-from" className="text-sm font-medium text-foreground">
              {t("web.workspaceSettings.serverMail.emailFrom")}
            </label>
            <p className="text-sm text-muted-foreground">
              {t("web.workspaceSettings.serverMail.emailFromDescription")}
            </p>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-mail-public-url"
                type="url"
                className="w-full shrink-0 sm:w-[250px]"
                value={publicAppUrl}
                autoComplete="off"
                disabled={busy || testing}
                onChange={(e) => setPublicAppUrl(e.target.value)}
              />
            }
          >
            <label htmlFor="setup-mail-public-url" className="text-sm font-medium text-foreground">
              {t("web.workspaceSettings.serverMail.publicAppUrl")}
            </label>
            <p className="text-sm text-muted-foreground">
              {t("web.workspaceSettings.serverMail.publicAppUrlDescription")}
            </p>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-mail-recipient"
                type="email"
                className={cn(
                  "w-full shrink-0 sm:w-[250px]",
                  inputErrorClassName(mailTestFieldErrors.testRecipient),
                )}
                value={testRecipient}
                autoComplete="email"
                disabled={busy || testing}
                required
                aria-invalid={mailTestFieldErrors.testRecipient || undefined}
                onFocus={() => clearMailTestFieldError("testRecipient")}
                onChange={(e) => {
                  setTestRecipient(e.target.value);
                  if (isValidOwnerEmail(e.target.value)) {
                    clearMailTestFieldError("testRecipient");
                  }
                }}
              />
            }
          >
            <label htmlFor="setup-mail-recipient" className="text-sm font-medium text-foreground">
              {t("web.setupWizard.mailRecipient")}
            </label>
          </SettingsFieldRow>

          {testFailedMessage ? (
            <Alert variant="error" className="mt-6" data-testid="setup-mail-test-failed">
              <AlertTitle>{t("web.workspaceSettings.serverMail.testFailedTitle")}</AlertTitle>
              <AlertDescription>
                <p>{testFailedMessage}</p>
                <p className="mt-2">{t("web.workspaceSettings.serverMail.testFailedBody")}</p>
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="mt-8 flex w-full items-center justify-end gap-2">
            <Button
              type="button"
              className="h-9 px-3"
              disabled={busy || testing}
              onClick={() => void handleTestEmail()}
            >
              {testing
                ? t("web.workspaceSettings.serverMail.testingCountdown", { seconds: testSecondsLeft })
                : t("web.setupWizard.mailTest")}
            </Button>
          </div>
        </div>
      ) : null}

      {step === "server" ? (
        <div className="flex flex-col">
          <SettingsFieldRow
            control={
              <Input
                id="setup-public-app-url"
                className="w-full shrink-0 sm:w-[250px]"
                value={publicAppUrl}
                placeholder="https://vault.example.com"
                disabled={busy}
                onChange={(e) => setPublicAppUrl(e.target.value)}
              />
            }
          >
            <label htmlFor="setup-public-app-url" className="text-sm font-medium text-foreground">
              {t("web.setupWizard.publicAppUrl")}
            </label>
            <p className="text-sm text-muted-foreground">
              {t("web.workspaceSettings.serverMail.publicAppUrlDescription")}
            </p>
          </SettingsFieldRow>
        </div>
      ) : null}

      {step === "owner" ? (
        <div className="flex w-full flex-col">
          <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-center gap-6">
              <WorkspaceLogoTile
                className="size-[60px] shrink-0"
                tileColor={tileColor}
                hasCustomLogo={Boolean(logoPreviewUrl)}
                imageSrc={logoPreviewUrl ?? undefined}
                loading={false}
              />
              <div className="flex flex-wrap items-center gap-3">
                <input
                  ref={logoFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) {
                      void handleLogoFileSelected(file);
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 gap-1.5 px-3"
                  disabled={busy}
                  onClick={() => logoFileInputRef.current?.click()}
                >
                  <UploadIcon />
                  {logoPreviewUrl
                    ? t("web.workspaceSettings.general.replaceLogo")
                    : t("web.workspaceSettings.general.uploadLogo")}
                </Button>
                {!logoPreviewUrl ? (
                  <>
                    <span className="text-base text-foreground">{t("web.workspaceSettings.general.or")}</span>
                    <WorkspaceTileColorPicker
                      value={tileColor}
                      disabled={busy}
                      t={t}
                      onChange={setTileColor}
                    />
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-9 px-3"
                    disabled={busy}
                    onClick={() => clearPendingLogo()}
                  >
                    {t("web.workspaceSettings.general.removeLogo")}
                  </Button>
                )}
              </div>
            </div>

            <SettingsFieldRow
              control={
                <Input
                  id="setup-workspace-name"
                  className="w-full shrink-0 sm:w-[250px]"
                  value={workspaceName}
                  required
                  disabled={busy}
                  onChange={(e) => setWorkspaceName(e.target.value)}
                />
              }
            >
              <label htmlFor="setup-workspace-name" className="text-sm font-medium text-foreground">
                {t("web.workspaceSettings.general.nameLabel")}
              </label>
              <p className="text-sm text-muted-foreground">{t("web.setupWizard.workspaceNameHint")}</p>
            </SettingsFieldRow>
          </div>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-owner-email"
                type="email"
                className={cn(
                  "w-full shrink-0 sm:w-[250px]",
                  ownerEmailShowError &&
                    "border-destructive shadow-[0_0_0_2px_hsl(var(--destructive)_/_0.4)] focus-visible:ring-0",
                )}
                value={ownerEmail}
                required
                disabled={busy}
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                inputMode="email"
                aria-invalid={ownerEmailShowError || undefined}
                onFocus={() => {
                  setOwnerEmailShowError(false);
                }}
                onBlur={() => {
                  if (ownerEmail.trim().length > 0 && !isValidOwnerEmail(ownerEmail)) {
                    setOwnerEmailShowError(true);
                  }
                }}
                onChange={(e) => {
                  setOwnerEmail(e.target.value);
                  if (error) {
                    setError(null);
                  }
                }}
              />
            }
          >
            <label htmlFor="setup-owner-email" className="text-sm font-medium text-foreground">
              {t("web.setupWizard.ownerEmail")}
            </label>
            <p className="text-sm text-muted-foreground">{t("web.setupWizard.ownerEmailHint")}</p>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-first-name"
                className="w-full shrink-0 sm:w-[250px]"
                value={firstName}
                required
                disabled={busy}
                autoComplete="given-name"
                onChange={(e) => setFirstName(e.target.value)}
              />
            }
          >
            <label htmlFor="setup-first-name" className="text-sm font-medium text-foreground">
              {t("web.setupWizard.firstName")}
            </label>
            <p className="text-sm text-muted-foreground">{t("web.settingsPopup.general.firstNameHint")}</p>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-last-name"
                className="w-full shrink-0 sm:w-[250px]"
                value={lastName}
                disabled={busy}
                autoComplete="family-name"
                onChange={(e) => setLastName(e.target.value)}
              />
            }
          >
            <label htmlFor="setup-last-name" className="text-sm font-medium text-foreground">
              {t("web.setupWizard.lastName")}
            </label>
            <p className="text-sm text-muted-foreground">{t("web.settingsPopup.general.lastNameHint")}</p>
          </SettingsFieldRow>

          <FieldDivider />

          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-sm font-medium text-foreground">
                {t("web.setupWizard.invitesLabel")}
              </label>
              <p className="text-sm text-muted-foreground">{t("web.setupWizard.invitesHint")}</p>
            </div>
            <SetupInviteEmailsTagsInput
              ref={inviteEmailsInputRef}
              value={inviteEmails}
              disabled={busy}
              removeTagAriaLabel={(tag) => t("web.setupWizard.invitesRemoveTagAria", { tag })}
              inputAriaLabel={t("web.setupWizard.invitesInputAria")}
              onChange={setInviteEmails}
            />
          </div>
        </div>
      ) : null}

      {step === "password" ? (
        <div className="flex flex-col">
          <SettingsFieldRow
            control={
              <Input
                id="setup-master-password"
                type="password"
                className="w-full shrink-0 sm:w-[250px]"
                value={masterPassword}
                autoComplete="new-password"
                disabled={busy}
                onChange={(e) => setMasterPassword(e.target.value)}
              />
            }
          >
            <label htmlFor="setup-master-password" className="text-sm font-medium text-foreground">
              {t("auth.registration.masterPassword")}
            </label>
            <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
              <li className="flex items-center gap-2">
                {masterPassword.length >= MIN_MASTER_PASSWORD_LENGTH ? (
                  <RequirementCheckIcon className="size-4 text-green-600" />
                ) : (
                  <RequirementCrossIcon className="size-4 text-destructive" />
                )}
                {t("auth.registration.reqPasswordLength", { min: MIN_MASTER_PASSWORD_LENGTH })}
              </li>
            </ul>
          </SettingsFieldRow>

          <FieldDivider />

          <SettingsFieldRow
            control={
              <Input
                id="setup-repeat-master-password"
                type="password"
                className="w-full shrink-0 sm:w-[250px]"
                value={repeatMasterPassword}
                autoComplete="new-password"
                disabled={busy}
                onChange={(e) => setRepeatMasterPassword(e.target.value)}
              />
            }
          >
            <label htmlFor="setup-repeat-master-password" className="text-sm font-medium text-foreground">
              {t("auth.registration.repeatMasterPassword")}
            </label>
            <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
              <li className="flex items-center gap-2">
                {repeatMasterPassword.length > 0 && masterPassword === repeatMasterPassword ? (
                  <RequirementCheckIcon className="size-4 text-green-600" />
                ) : (
                  <RequirementCrossIcon className="size-4 text-destructive" />
                )}
                {repeatMasterPassword.length > 0 && masterPassword === repeatMasterPassword
                  ? t("web.setupWizard.passwordsMatch")
                  : t("web.setupWizard.passwordsMismatch")}
              </li>
            </ul>
          </SettingsFieldRow>
        </div>
      ) : null}

      {step === "recovery" && recoverySecret ? (
        <div className="flex w-full flex-col gap-6">
          <div className="flex items-start gap-3 rounded-md border border-border bg-muted/40 p-4">
            <RecoveryInfoTriangleIcon className="mt-0.5 size-5 shrink-0" />
            <p className="text-sm text-muted-foreground">{t("auth.registration.recovery.description")}</p>
          </div>
          <div className="rounded-lg bg-secondary p-4">
            <p
              className="break-all text-center font-mono text-base leading-6 text-foreground"
              title={recoverySecret}
            >
              {recoverySecret}
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-3">
            <Button type="button" variant="outline" onClick={() => void handleRecoveryCopy()}>
              {recoveryCopied ? <Check className="size-4" /> : <Copy className="size-4" />}
              {recoveryCopied ? t("web.keyForm.copied") : t("auth.registration.recovery.copy")}
            </Button>
            <Button type="button" variant="outline" onClick={() => void handleRecoveryDownload()}>
              <Download className="size-4" />
              {t("auth.registration.recovery.downloadPdf")}
            </Button>
          </div>
        </div>
      ) : null}

      {step === "recovery" && !recoverySecret && recoveryExported ? (
        <div className="flex w-full flex-col gap-6">
          {/* Hint is shown once via SetupWizardShell description (resumeFinishHint). */}
        </div>
      ) : null}
    </>
  );

  const footerBusy = busy || testing;
  const stepFooter =
    step === "mail" ? (
      <>
        <Button
          type="button"
          variant="outline"
          className="h-9 px-3"
          disabled={footerBusy}
          onClick={() => void handleSkipMail()}
        >
          {t("web.setupWizard.mailSkip")}
        </Button>
        <Button
          type="button"
          className="h-9 px-3"
          disabled={footerBusy}
          onClick={() => void handleMailContinue()}
        >
          {t("web.setupWizard.mailNext")}
        </Button>
      </>
    ) : step === "server" ? (
      <Button
        type="button"
        className="h-9 px-3"
        disabled={busy}
        onClick={() => void handleServerContinue()}
      >
        {t("web.setupWizard.ownerNext")}
      </Button>
    ) : step === "owner" ? (
      <Button
        type="button"
        className="h-9 px-3"
        disabled={
          busy ||
          !isValidOwnerEmail(ownerEmail) ||
          !workspaceName.trim() ||
          !firstName.trim()
        }
        onClick={() => void handleOwnerContinue()}
      >
        {t("web.setupWizard.ownerNext")}
      </Button>
    ) : step === "password" ? (
      <Button
        type="button"
        className="h-9 px-3"
        disabled={
          busy ||
          !masterPassword ||
          !repeatMasterPassword ||
          !masterPasswordMeetsNewPasswordPolicy(masterPassword) ||
          masterPassword !== repeatMasterPassword
        }
        onClick={() => void handlePasswordSubmit()}
      >
        {t("auth.registration.submit")}
      </Button>
    ) : step === "recovery" && (recoverySecret || recoveryExported) ? (
      <Button
        type="button"
        className="h-9 px-3"
        disabled={!recoveryExported || busy}
        onClick={() => void handleFinish()}
      >
        {t("web.setupWizard.finish")}
      </Button>
    ) : step === "enrollFailed" || step === "registerFailed" ? (
      <Button
        type="button"
        className="h-9 px-3"
        disabled={busy}
        onClick={() => void retryDeviceRegistration()}
      >
        {t("web.setupWizard.deviceRegistration.retry")}
      </Button>
    ) : null;

  return (
    <SetupWizardShell
      activeStep={activeNavStep}
      reachableIndex={reachableIndex}
      onSelectStep={(next) => {
        if (
          busy ||
          testing ||
          step === "finishing" ||
          step === "enrolling" ||
          step === "enrollFailed" ||
          step === "registerFailed"
        ) {
          return;
        }
        if (step === "owner" && next !== "owner") {
          flushInviteEmails();
        }
        setError(null);
        setStep(next);
      }}
      t={t}
      title={title}
      description={description}
      footer={stepFooter}
    >
      {stepBody}
    </SetupWizardShell>
  );
}
