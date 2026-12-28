import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AccountUserBar,
  AuthShell,
  Button,
  Input,
  OkkeyLogoMark,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  cn,
} from "@okkey/ui";
import { formatWebMessage, getWebLocaleNativeName, READY_WEB_LOCALES, type WebLocale, type WebMessageValues, intlLocaleTag } from "@okkey/i18n";
import { buildVaultUnlockAttestation, UnsupportedIdentityBundleError } from "@okkey/crypto";
import { isClientUpgradeRequiredError } from "@okkey/api";
import {
  readShortMasterPasswordHintDismissed,
  shouldSuggestLongerMasterPassword,
  writeShortMasterPasswordHintDismissed,
} from "@okkey/types";
import { toast } from "sonner";

import {
  VAULT_UNLOCK_SESSION_STORAGE_KEY,
  type UnlockWithMasterPasswordResult,
} from "@okkey/vault";

import { Toaster } from "../../components/toaster";
import { AUTOFILL_MSG } from "../../lib/autofillMessages";
import { createCoreClient, isUnauthorizedApiError } from "../../lib/api";
import { formatExtensionPopupError, isSessionOrDeviceAuthFailure } from "../../lib/apiErrors";
import { applyExtensionStoredTheme } from "../../lib/applyExtensionTheme";
import {
  buildExtensionAuthStartUrl,
  createPkcePair,
  getExtensionCallbackUrl,
} from "../../lib/pkce";
import { OKKEY_SAAS_WEB_BASE_URL } from "../../lib/deviceChannel";
import { isIsolatedExtensionBuild } from "../../lib/extensionBuildFlags";
import {
  assertServerUrlAllowedByManagedPolicy,
  isSaasHostAllowed,
  managedPoliciesEqual,
  MANAGED_POLICY_DENY_EXTERNAL_URL_ERROR,
  MANAGED_POLICY_DENY_NO_ALLOWED_URL_ERROR,
  resolveManagedPolicySnapshot,
  resolvePreferredServerUrl,
  subscribeManagedPolicy,
  type ExtensionManagedPolicy,
  EMPTY_MANAGED_POLICY,
} from "../../lib/managedPolicy";
import {
  type DeviceTrustSnapshot,
  markExtensionDeviceDeferred,
  pollExtensionDeviceTrust,
  resolveExtensionDeviceTrust,
  requestExtensionShareReapproval,
  retryExtensionDeviceRegistration,
  revokeExtensionDeviceBestEffort,
} from "../../lib/deviceTrust";
import {
  accountRestorePageUrl,
  deviceTrustErrorMessage,
} from "../../lib/deviceTrustErrorMessage";
import {
  PASSKEY_HANDOFF_START,
  PASSKEY_HANDOFF_STORAGE_KEY,
  passkeyHandoffPageUrl,
  type PasskeyHandoffStored,
} from "../../lib/passkeyHandoffPoll";
import { clearExtensionDeviceSigningKey } from "../../lib/deviceSigningKey";
import {
  readExtensionBioUnlockWrap,
  readExtensionPinUnlockWrap,
} from "../../lib/extensionDeviceUnlockStore";
import {
  clearExtensionServerKeyShareMemory,
  ensureExtensionVaultBundle,
  rewriteExtensionClearedDeviceShare,
  unlockExtensionVault,
  upgradeExtensionMlDsaIdentity,
  upgradeExtensionX25519Identity,
  wipeUnlockSecrets,
} from "../../lib/extensionUnlock";
import {
  extensionVaultCacheIsUsable,
  resolveExtensionBlockedOrRejectedScreen,
  resolveExtensionTrustErrorBoot,
  shouldPollExtensionTrustRecovery,
  shouldReloadVaultAfterTrustRecovery,
} from "../../lib/extensionOfflineBoot";
import { initExtensionCrypto } from "../../lib/initExtensionCrypto";
import {
  loadExtensionLocale,
  readStoredExtensionLocale,
  writeStoredExtensionLocale,
} from "../../lib/locale";
import { flushPendingClipboardClearInPage, POPUP_PORT_NAME } from "../../lib/extensionVaultLifecycle";
import {
  clearExtensionUnlockSession,
  DEFAULT_EXTENSION_IDLE_LOCK_MS,
  extensionUnlockSessionExceededIdle,
  persistExtensionUnlockSession,
  readExtensionDevicePrefs,
  readExtensionUnlockSessionIfFresh,
  resolveExtensionIdleLockMs,
  vaultIdleLockMsFromServerSeconds,
} from "../../lib/extensionVaultSession";
import {
  WEB_BASE_URL_UNREACHABLE_ERROR,
  probeWebBaseUrl,
} from "../../lib/probeWebBaseUrl";
import {
  clearExtensionSessionArea,
  normalizeWebBaseUrl,
  readAccountIdentity,
  readDeviceId,
  readLastServer,
  readProfile,
  readSession,
  resolveApiBaseFromWebBase,
  wipeAllExtensionData,
  writeAccountIdentity,
  writeLastServer,
  writePkcePending,
  writeProfile,
  WEB_BASE_URL_REQUIRED_ERROR,
  WEB_BASE_URL_SCHEME_ERROR,
  type ExtensionHostMode,
  type ExtensionProfile,
  type ExtensionSession,
} from "../../lib/storage";
import { readExtensionVaultBundle } from "../../lib/vaultStorage";
import { ExtensionUnlockForm } from "./ExtensionUnlockForm";
import { VaultPopup } from "./VaultPopup";

/**
 * MVP: self-hosted server URL only. Set true (or wire to env later) to restore
 * SaaS / Self-hosted tabs without rewriting the sign-in flow.
 * Isolated builds and managed DenyExternalServerUrls also suppress SaaS.
 */
const ENABLE_SAAS_SIGNIN_DEFAULT = false;

/**
 * Device sleep / OS lock and idle-after-popup-close are owned by the background
 * service worker (chrome.idle + chrome.alarms + popup port disconnect).
 * Do NOT use document.visibilitychange / window blur here — popup close would
 * false-trigger a lock. Optional lock-on-popup-close is a user setting (default off).
 * While the popup is open we still poll idle for in-popup inactivity.
 */

type Screen =
  | "loading"
  | "server"
  | "signing-in"
  | "pending"
  | "blocked"
  | "rejected"
  | "unlock"
  | "vault"
  | "error";

type AccountIdentity = {
  email: string;
  firstName: string;
  lastName: string;
};

function formatAbsoluteDate(iso: string, locale: WebLocale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(intlLocaleTag(locale), {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function ServerUrlHelpIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden {...props}>
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.25" />
      <path
        d="M6.35 6.2c0-.95.72-1.7 1.7-1.7.96 0 1.68.72 1.68 1.62 0 .78-.4 1.18-1.02 1.55-.58.35-.78.58-.78 1.08v.25"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <circle cx="8" cy="11.35" r="0.7" fill="currentColor" />
    </svg>
  );
}

export function PopupApp() {
  const [screen, setScreen] = useState<Screen>("loading");
  const screenRef = useRef<Screen>(screen);
  screenRef.current = screen;
  const [locale, setLocale] = useState<WebLocale>(() => readStoredExtensionLocale());
  const [profile, setProfile] = useState<ExtensionProfile | null>(null);
  const [session, setSession] = useState<ExtensionSession | null>(null);
  const profileRef = useRef(profile);
  const sessionRef = useRef(session);
  profileRef.current = profile;
  sessionRef.current = session;
  const [trust, setTrust] = useState<DeviceTrustSnapshot | null>(null);
  const [identity, setIdentity] = useState<AccountIdentity | null>(null);
  const [hostMode, setHostMode] = useState<ExtensionHostMode>("self-hosted");
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [managedPolicy, setManagedPolicy] = useState<ExtensionManagedPolicy>(EMPTY_MANAGED_POLICY);
  const managedPolicyRef = useRef(managedPolicy);
  managedPolicyRef.current = managedPolicy;
  const isolatedBuild = isIsolatedExtensionBuild();
  const enableSaasSignin =
    ENABLE_SAAS_SIGNIN_DEFAULT &&
    isSaasHostAllowed({ policy: managedPolicy, isolatedBuild, saasWebBaseUrl: OKKEY_SAAS_WEB_BASE_URL });
  const serverUrlLockedByPolicy =
    managedPolicy.denyExternalServerUrls && Boolean(managedPolicy.serverUrl);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [handoffNotice, setHandoffNotice] = useState<
    "opening" | PasskeyHandoffStored["status"] | "error" | null
  >(null);
  const confirmedHandoffRef = useRef<string | null>(null);
  const [suggestLongerMasterPassword, setSuggestLongerMasterPassword] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [hasBioWrap, setHasBioWrap] = useState(false);
  const [pinEnabled, setPinEnabled] = useState(false);
  const [hasPinWrap, setHasPinWrap] = useState(false);
  const [unlockEpoch, setUnlockEpoch] = useState(0);
  /** Bumps when trust recovers while already unlocked so VaultPopup remounts and reloads data. */
  const [vaultReloadEpoch, setVaultReloadEpoch] = useState(0);
  const [unlockSecrets, setUnlockSecrets] = useState<UnlockWithMasterPasswordResult | null>(null);
  const [encryptedPrivateKeyPayload, setEncryptedPrivateKeyPayload] = useState<string | null>(null);
  const [vaultIdleLockMs, setVaultIdleLockMs] = useState(DEFAULT_EXTENSION_IDLE_LOCK_MS);
  const serverUrlInputRef = useRef<HTMLInputElement>(null);
  const unlockSecretsRef = useRef<UnlockWithMasterPasswordResult | null>(null);

  const t = useCallback(
    (key: string, values?: WebMessageValues) => formatWebMessage(locale, key, values ?? {}),
    [locale],
  );

  const formatServerUrlError = useCallback(
    (err: unknown): string => {
      const message = err instanceof Error ? err.message : String(err);
      if (message === WEB_BASE_URL_REQUIRED_ERROR) {
        return t("auth.extension.errorBaseUrlRequired");
      }
      if (message === WEB_BASE_URL_SCHEME_ERROR) {
        return t("auth.extension.errorBaseUrlScheme");
      }
      if (message === WEB_BASE_URL_UNREACHABLE_ERROR) {
        return t("auth.extension.errorServerUnreachable");
      }
      if (
        message === MANAGED_POLICY_DENY_EXTERNAL_URL_ERROR ||
        message === MANAGED_POLICY_DENY_NO_ALLOWED_URL_ERROR
      ) {
        return t("auth.extension.errorServerUrlDeniedByPolicy");
      }
      return message;
    },
    [t],
  );

  const onLocaleChange = (next: WebLocale) => {
    setLocale(next);
    void writeStoredExtensionLocale(next);
  };

  useEffect(() => {
    void loadExtensionLocale().then((stored) => {
      setLocale((current) => (current === stored ? current : stored));
    });
  }, []);

  const languageSelect = (
    <Select value={locale} onValueChange={(v) => onLocaleChange(v as WebLocale)} variant="inline">
      <SelectTrigger
        aria-label={t("web.shell.language.ariaLabel")}
        className="text-sm font-medium text-foreground"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {READY_WEB_LOCALES.map((code) => (
          <SelectItem key={code} value={code}>
            {getWebLocaleNativeName(code)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const loadIdentity = useCallback(async (apiBaseUrl: string, accessToken: string, userId?: string) => {
    try {
      const core = createCoreClient(apiBaseUrl, accessToken);
      const account = await core.getAccountProfile();
      // Pending sessions receive display name only (no email / idle prefs).
      const nextIdentity = {
        email: (account.email ?? "").trim(),
        firstName: (account.first_name ?? "").trim(),
        lastName: (account.last_name ?? "").trim(),
      };
      setIdentity(nextIdentity);
      await writeAccountIdentity(nextIdentity);
      if (typeof account.vault_idle_lock_seconds === "number") {
        if (userId) {
          const idleMs = await resolveExtensionIdleLockMs({
            userId,
            serverIdleLockSeconds: account.vault_idle_lock_seconds,
          });
          setVaultIdleLockMs(idleMs);
        } else {
          setVaultIdleLockMs(vaultIdleLockMsFromServerSeconds(account.vault_idle_lock_seconds));
        }
      }
      return account;
    } catch (err: unknown) {
      if (isUnauthorizedApiError(err)) {
        throw err;
      }
      setIdentity(await readAccountIdentity());
      return null;
    }
  }, []);

  const tryRestoreUnlockSession = useCallback(async (userId: string): Promise<boolean> => {
    const fresh = await readExtensionUnlockSessionIfFresh(userId);
    // Share C must exist to restore; null means incomplete / mismatched session — do not unlock.
    if (!fresh?.passwordShareC) {
      return false;
    }
    const bundle = await readExtensionVaultBundle(userId);
    if (!bundle?.encrypted_private_key?.payload) {
      return false;
    }
    // Popup JS context is destroyed on close. Session restore must re-init WASM
    // before folder metadata / attachment decrypt (unlike unlock-with-MP, which
    // already calls initExtensionCrypto inside unlockExtensionVault).
    try {
      await initExtensionCrypto();
    } catch (err: unknown) {
      console.error("[extension] crypto init failed on session restore", err);
      return false;
    }
    const secrets: UnlockWithMasterPasswordResult = {
      vaultKey: fresh.vaultKey,
      passwordShareC: fresh.passwordShareC,
    };
    wipeUnlockSecrets(unlockSecretsRef.current);
    unlockSecretsRef.current = secrets;
    setUnlockSecrets(secrets);
    let identityPayload = bundle.encrypted_private_key.payload;
    const currentProfile = profileRef.current;
    const currentSession = sessionRef.current;
    if (currentProfile && currentSession?.access_token) {
      try {
        const core = createCoreClient(currentProfile.apiBaseUrl, currentSession.access_token);
        const afterMlDsa = await upgradeExtensionMlDsaIdentity({
          core,
          userId,
          vaultKey: secrets.vaultKey,
          bundle,
        });
        const upgraded = await upgradeExtensionX25519Identity({
          core,
          userId,
          vaultKey: secrets.vaultKey,
          bundle: afterMlDsa,
        });
        identityPayload = upgraded.encrypted_private_key.payload;
      } catch {
        /* Session restore stays unlocked if the identity upgrade cannot run. */
      }
    }
    setEncryptedPrivateKeyPayload(identityPayload);
    setVaultIdleLockMs(fresh.idleLockMs);
    void applyExtensionStoredTheme();
    setScreen("vault");
    void browser.runtime.sendMessage({ type: AUTOFILL_MSG.unlocked }).catch(() => {
      /* popup may be the only listener besides SW */
    });
    return true;
  }, []);

  const applyServerPreference = useCallback((mode: ExtensionHostMode, webBaseUrl: string) => {
    setHostMode(mode);
    setBaseUrlInput(mode === "saas" ? OKKEY_SAAS_WEB_BASE_URL : webBaseUrl);
  }, []);

  const applyManagedPolicyToUi = useCallback(
    async (policy: ExtensionManagedPolicy) => {
      if (!managedPoliciesEqual(managedPolicyRef.current, policy)) {
        setManagedPolicy(policy);
      }
      if (policy.serverUrl) {
        applyServerPreference("self-hosted", policy.serverUrl);
        return;
      }
      // Policy removed / unset: unlock the field on the server screen and restore
      // the last self-hosted preference when present.
      const currentScreen = screenRef.current;
      if (currentScreen !== "server" && currentScreen !== "loading") {
        return;
      }
      const lastServer = await readLastServer();
      if (lastServer?.hostMode === "self-hosted" && lastServer.webBaseUrl) {
        applyServerPreference("self-hosted", lastServer.webBaseUrl);
      } else {
        applyServerPreference("self-hosted", "");
      }
    },
    [applyServerPreference],
  );

  const resetToServerAfterWipe = useCallback(async () => {
    setProfile(null);
    setSession(null);
    setTrust(null);
    setIdentity(null);
    setUnlockSecrets(null);
    setEncryptedPrivateKeyPayload(null);
    const policy = await resolveManagedPolicySnapshot();
    await applyManagedPolicyToUi(policy);
    const saasAllowed = isSaasHostAllowed({
      policy,
      isolatedBuild,
      saasWebBaseUrl: OKKEY_SAAS_WEB_BASE_URL,
    });
    if (!policy.serverUrl) {
      const lastServer = await readLastServer();
      if (lastServer) {
        const mode: ExtensionHostMode =
          !saasAllowed || lastServer.hostMode !== "saas" ? "self-hosted" : "saas";
        applyServerPreference(
          mode,
          mode === "self-hosted"
            ? lastServer.hostMode === "self-hosted"
              ? lastServer.webBaseUrl
              : ""
            : OKKEY_SAAS_WEB_BASE_URL,
        );
      } else if (saasAllowed && ENABLE_SAAS_SIGNIN_DEFAULT) {
        applyServerPreference("saas", OKKEY_SAAS_WEB_BASE_URL);
      } else {
        applyServerPreference("self-hosted", "");
      }
    }
    setScreen("server");
  }, [applyManagedPolicyToUi, applyServerPreference, isolatedBuild]);

  const wipeLocalAndReset = useCallback(async () => {
    wipeUnlockSecrets(unlockSecretsRef.current);
    unlockSecretsRef.current = null;
    setUnlockSecrets(null);
    setEncryptedPrivateKeyPayload(null);
    clearExtensionServerKeyShareMemory();
    // Preserve device signing keys across 401 / account wipe so re-login can still
    // prove bind-session. Blocked/rejected paths clear keys inside deviceTrust.
    await wipeAllExtensionData();
    await resetToServerAfterWipe();
  }, [resetToServerAfterWipe]);

  const applyTrustSnapshot = useCallback(
    async (snapshot: DeviceTrustSnapshot, userId?: string) => {
      setTrust(snapshot);
      const blockedOrRejected = resolveExtensionBlockedOrRejectedScreen(snapshot.status);
      if (blockedOrRejected) {
        // Keep the account session so the blocked / rejected screen matches the
        // server status (same in Chromium and Firefox). Unlock material must go.
        wipeUnlockSecrets(unlockSecretsRef.current);
        unlockSecretsRef.current = null;
        setUnlockSecrets(null);
        setEncryptedPrivateKeyPayload(null);
        void clearExtensionSessionArea();
        setScreen(blockedOrRejected);
        return;
      }
      if (snapshot.status === "trusted") {
        // Trust recovered while already unlocked (offline unlock → server back).
        // Keep in-memory secrets (no second biometric / PIN) and remount vault data.
        if (
          shouldReloadVaultAfterTrustRecovery({
            nextTrustStatus: snapshot.status,
            hasUnlockSecrets: Boolean(unlockSecretsRef.current),
          })
        ) {
          setError(null);
          setVaultReloadEpoch((n) => n + 1);
          return;
        }
        if (userId) {
          const restored = await tryRestoreUnlockSession(userId);
          if (restored) {
            return;
          }
        }
        setScreen("unlock");
      } else if (snapshot.status === "error") {
        // Offline unlock only when listDevices failed as unreachable (transport /
        // timeout / 5xx). Auth answers are thrown earlier; other server errors
        // keep the error screen (Back → wipe → sign-in).
        const bootScreen = resolveExtensionTrustErrorBoot({
          hasLocalVaultCache: extensionVaultCacheIsUsable(
            userId ? await readExtensionVaultBundle(userId) : null,
          ),
          serverUnreachable: snapshot.serverUnreachable === true,
        });
        if (bootScreen === "unlock" && userId) {
          // Already unlocked offline — do not tear down vault on a poll that still fails.
          if (unlockSecretsRef.current) {
            setError(null);
            return;
          }
          // Same chrome.storage.session idle rules as trusted boot — no new
          // persistence and no timeout extension; stale session → lock screen.
          const restored = await tryRestoreUnlockSession(userId);
          if (restored) {
            return;
          }
          wipeUnlockSecrets(unlockSecretsRef.current);
          unlockSecretsRef.current = null;
          setUnlockSecrets(null);
          setEncryptedPrivateKeyPayload(null);
          setError(null);
          setScreen("unlock");
          return;
        }
        if (bootScreen === "sign-in") {
          wipeUnlockSecrets(unlockSecretsRef.current);
          unlockSecretsRef.current = null;
          setUnlockSecrets(null);
          setEncryptedPrivateKeyPayload(null);
          void clearExtensionSessionArea();
          setError(null);
          setScreen("server");
          return;
        }
        wipeUnlockSecrets(unlockSecretsRef.current);
        unlockSecretsRef.current = null;
        setUnlockSecrets(null);
        setEncryptedPrivateKeyPayload(null);
        void clearExtensionSessionArea();
        if (snapshot.needsRecovery) {
          // Recovery screen explains the next step; no toast with the raw code.
          setError(null);
        } else {
          const message = deviceTrustErrorMessage(snapshot.errorMessage, t);
          setError(message);
          toast.error(message);
        }
        setScreen("error");
      } else if (snapshot.status === "pending" || snapshot.status === "checking") {
        // Defense in depth: unlock secrets must not survive lost device trust
        // (e.g. web revoke → re-pending) even if resolve already cleared session.
        wipeUnlockSecrets(unlockSecretsRef.current);
        unlockSecretsRef.current = null;
        setUnlockSecrets(null);
        setEncryptedPrivateKeyPayload(null);
        void clearExtensionSessionArea();
        setScreen("pending");
      } else {
        wipeUnlockSecrets(unlockSecretsRef.current);
        unlockSecretsRef.current = null;
        setUnlockSecrets(null);
        setEncryptedPrivateKeyPayload(null);
        void clearExtensionSessionArea();
        setScreen("pending");
      }
    },
    [tryRestoreUnlockSession, t],
  );

  const refreshTrust = useCallback(
    async (apiBaseUrl: string, accessToken: string, userId?: string) => {
      try {
        const core = createCoreClient(apiBaseUrl, accessToken);
        const shareB64 = userId
          ? (await readExtensionVaultBundle(userId))?.device_share_b64
          : undefined;
        const snapshot = await resolveExtensionDeviceTrust(core, {
          deviceShareB64: shareB64,
          userId,
        });
        await applyTrustSnapshot(snapshot, userId);
        void loadIdentity(apiBaseUrl, accessToken, userId).catch(async (err: unknown) => {
          if (!isSessionOrDeviceAuthFailure(err)) {
            return;
          }
          // Profile stays closed until the device is trusted. Device list already
          // succeeded, so keep waiting for approval instead of signing out.
          if (snapshot.status === "pending" || snapshot.status === "checking") {
            return;
          }
          await wipeLocalAndReset();
        });
      } catch (err: unknown) {
        if (isSessionOrDeviceAuthFailure(err) || isUnauthorizedApiError(err)) {
          await wipeLocalAndReset();
          return;
        }
        throw err;
      }
    },
    [applyTrustSnapshot, loadIdentity, wipeLocalAndReset],
  );

  const onPasskeyHandoff = useCallback(async () => {
    if (!profile || !session || !trust?.deviceId) {
      return;
    }
    if (handoffNotice === "opening" || handoffNotice === "waiting") {
      return;
    }
    setHandoffNotice("opening");
    try {
      const core = createCoreClient(profile.apiBaseUrl, session.access_token);
      const created = await core.createPasskeyHandoff(trust.deviceId);
      await browser.tabs.create({
        url: passkeyHandoffPageUrl(profile.webBaseUrl, created.request_id),
      });
      await browser.runtime.sendMessage({
        type: PASSKEY_HANDOFF_START,
        apiBaseUrl: profile.apiBaseUrl,
        accessToken: session.access_token,
        deviceId: trust.deviceId,
        requestId: created.request_id,
      });
      setHandoffNotice("waiting");
    } catch {
      setHandoffNotice("error");
    }
  }, [handoffNotice, profile, session, trust?.deviceId]);

  useEffect(() => {
    void applyExtensionStoredTheme();
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function boot(): Promise<void> {
      void applyExtensionStoredTheme();
      // Shared snapshot + brief retry covers the force-install managed-storage race.
      const policy = await resolveManagedPolicySnapshot();
      if (cancelled) return;
      setManagedPolicy(policy);
      const saasAllowed =
        ENABLE_SAAS_SIGNIN_DEFAULT &&
        isSaasHostAllowed({
          policy,
          isolatedBuild,
          saasWebBaseUrl: OKKEY_SAAS_WEB_BASE_URL,
        });
      const existingProfile = await readProfile();
      const existingSession = await readSession();
      const lastServer = await readLastServer();
      if (cancelled) return;
      if (existingProfile) {
        setProfile(existingProfile);
        const mode: ExtensionHostMode =
          !saasAllowed || existingProfile.webBaseUrl !== OKKEY_SAAS_WEB_BASE_URL
            ? "self-hosted"
            : "saas";
        const preferred = resolvePreferredServerUrl({
          policy,
          uiWebBaseUrl: existingProfile.webBaseUrl,
        });
        applyServerPreference(mode === "saas" && !policy.serverUrl ? "saas" : "self-hosted", preferred);
      } else if (policy.serverUrl) {
        applyServerPreference("self-hosted", policy.serverUrl);
      } else if (lastServer) {
        const mode: ExtensionHostMode =
          !saasAllowed || lastServer.hostMode !== "saas" ? "self-hosted" : "saas";
        applyServerPreference(
          mode,
          mode === "self-hosted"
            ? lastServer.hostMode === "self-hosted"
              ? lastServer.webBaseUrl
              : ""
            : OKKEY_SAAS_WEB_BASE_URL,
        );
      } else if (!saasAllowed) {
        applyServerPreference("self-hosted", "");
      }
      const cachedIdentity = await readAccountIdentity();
      if (cancelled) return;
      if (cachedIdentity) {
        setIdentity(cachedIdentity);
      }
      if (existingProfile && existingSession) {
        // When deny-external is on, refuse to keep a profile outside the allowlist.
        if (policy.denyExternalServerUrls) {
          try {
            assertServerUrlAllowedByManagedPolicy(existingProfile.webBaseUrl, policy);
          } catch {
            setSession(null);
            applyServerPreference("self-hosted", policy.serverUrl ?? "");
            setScreen("server");
            return;
          }
        }
        setSession(existingSession);
        await refreshTrust(
          existingProfile.apiBaseUrl,
          existingSession.access_token,
          existingSession.user_id,
        );
        return;
      }
      setScreen("server");
    }
    void boot();
    return () => {
      cancelled = true;
      // Do NOT clearExtensionUnlockSession or wipeUnlockSecrets on popup unmount —
      // closing the popup must leave the session in chrome.storage.session for restore.
    };
  }, [applyServerPreference, isolatedBuild, refreshTrust]);

  // Keep the server URL field in sync when enterprise policy arrives or is removed
  // after the first open (Chrome force-install race / live policy updates).
  useEffect(() => {
    return subscribeManagedPolicy((policy) => {
      void applyManagedPolicyToUi(policy);
    });
  }, [applyManagedPolicyToUi]);

  // Tell the background SW the popup is open (resets idle) / closed (starts idle or locks).
  useEffect(() => {
    const port = browser.runtime.connect({ name: POPUP_PORT_NAME });
    void flushPendingClipboardClearInPage();
    return () => {
      try {
        port.disconnect();
      } catch {
        /* ignore */
      }
    };
  }, []);

  // Idle lock while vault is open. Background alarms cover closed-popup idle.
  // Do not use visibilitychange: popup close hides the document and is not sleep.
  useEffect(() => {
    if (screen !== "vault" || !session) {
      return;
    }
    const userId = session.user_id;
    const tick = () => {
      void extensionUnlockSessionExceededIdle(userId).then((exceeded) => {
        if (exceeded) {
          clearExtensionServerKeyShareMemory();
          wipeUnlockSecrets(unlockSecretsRef.current);
          unlockSecretsRef.current = null;
          setUnlockSecrets(null);
          setEncryptedPrivateKeyPayload(null);
          void clearExtensionUnlockSession();
          setUnlockEpoch((n) => n + 1);
          setScreen("unlock");
        }
      });
    };
    const timer = window.setInterval(tick, Math.min(5_000, Math.max(1_000, vaultIdleLockMs / 12)));
    return () => window.clearInterval(timer);
  }, [screen, session, vaultIdleLockMs]);

  // Background may clear the unlock session (device lock, idle alarm, lock-on-close).
  useEffect(() => {
    const area = browser.storage?.session;
    if (!area?.onChanged) {
      return;
    }
    const onChanged: Parameters<typeof area.onChanged.addListener>[0] = (changes) => {
      const change = changes[VAULT_UNLOCK_SESSION_STORAGE_KEY];
      if (!change || change.newValue != null) {
        return;
      }
      if (screen !== "vault") {
        return;
      }
      clearExtensionServerKeyShareMemory();
      wipeUnlockSecrets(unlockSecretsRef.current);
      unlockSecretsRef.current = null;
      setUnlockSecrets(null);
      setEncryptedPrivateKeyPayload(null);
      setUnlockEpoch((n) => n + 1);
      setScreen("unlock");
    };
    area.onChanged.addListener(onChanged);
    return () => {
      area.onChanged.removeListener(onChanged);
    };
  }, [screen]);

  useEffect(() => {
    if (screen !== "server" || hostMode !== "self-hosted") {
      return;
    }
    const id = window.setTimeout(() => {
      serverUrlInputRef.current?.focus();
      serverUrlInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, [screen, hostMode]);

  // Prefer biometrics, then PIN, when enabled on this device (same as web unlock).
  useEffect(() => {
    if (screen !== "unlock" || !session) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const prefs = await readExtensionDevicePrefs(session.user_id);
      const [pinWrap, bioWrap] = await Promise.all([
        prefs.pinEnabled ? readExtensionPinUnlockWrap(session.user_id) : Promise.resolve(null),
        prefs.biometricEnabled ? readExtensionBioUnlockWrap(session.user_id) : Promise.resolve(null),
      ]);
      if (cancelled) {
        return;
      }
      setPinEnabled(Boolean(prefs.pinEnabled));
      setHasPinWrap(Boolean(pinWrap));
      setBiometricEnabled(Boolean(prefs.biometricEnabled));
      setHasBioWrap(Boolean(bioWrap));
    })();
    return () => {
      cancelled = true;
    };
  }, [screen, session]);

  useEffect(() => {
    if ((screen !== "pending" && screen !== "blocked") || !profile || !session) {
      return;
    }
    const core = createCoreClient(profile.apiBaseUrl, session.access_token);
    const timer = window.setInterval(() => {
      void pollExtensionDeviceTrust(core, trust?.deviceId ?? null)
        .then(async (snapshot) => {
          if (snapshot.status === "rejected") {
            await markExtensionDeviceDeferred(snapshot.deviceId);
          }
          await applyTrustSnapshot(snapshot, session.user_id);
        })
        .catch((err: unknown) => {
          // Transient list failure: keep waiting. Log the error name only.
          console.warn("[okkey] device trust poll failed", {
            name: err instanceof Error ? err.name : typeof err,
          });
        });
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [screen, profile, session, trust?.deviceId, applyTrustSnapshot]);

  // Offline unlock: when trust failed as unreachable at popup open but a local
  // cache exists, keep probing so a reachable server restores trusted flow.
  useEffect(() => {
    if (
      !shouldPollExtensionTrustRecovery({
        screen,
        trustStatus: trust?.status,
        serverUnreachable: trust?.serverUnreachable,
      }) ||
      !profile ||
      !session
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshTrust(profile.apiBaseUrl, session.access_token, session.user_id).catch(() => {
        /* still offline — stay on unlock/vault */
      });
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [screen, profile, session, trust?.status, trust?.serverUnreachable, refreshTrust]);

  useEffect(() => {
    if (screen !== "pending" || !profile || !session) {
      return;
    }
    const area = browser.storage?.session;
    if (!area) {
      return;
    }
    let cancelled = false;
    const deviceId = trust?.deviceId ?? null;
    const applyStored = (value: PasskeyHandoffStored | undefined) => {
      if (!value || (deviceId && value.deviceId !== deviceId)) {
        return;
      }
      setHandoffNotice(value.status);
      if (value.status === "confirmed" && confirmedHandoffRef.current !== value.requestId) {
        confirmedHandoffRef.current = value.requestId;
        void refreshTrust(profile.apiBaseUrl, session.access_token, session.user_id);
      }
    };
    void area.get(PASSKEY_HANDOFF_STORAGE_KEY).then((stored) => {
      if (cancelled) {
        return;
      }
      applyStored(stored[PASSKEY_HANDOFF_STORAGE_KEY] as PasskeyHandoffStored | undefined);
    });
    const onChanged: Parameters<typeof area.onChanged.addListener>[0] = (changes) => {
      const change = changes[PASSKEY_HANDOFF_STORAGE_KEY];
      if (!change) {
        return;
      }
      applyStored(change.newValue as PasskeyHandoffStored | undefined);
    };
    area.onChanged.addListener(onChanged);
    return () => {
      cancelled = true;
      area.onChanged.removeListener(onChanged);
    };
  }, [screen, profile, session, trust?.deviceId, refreshTrust]);

  const onSaveServerAndLogin = async (event?: FormEvent) => {
    event?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const policy = await resolveManagedPolicySnapshot();
      setManagedPolicy(policy);
      const saasAllowed =
        ENABLE_SAAS_SIGNIN_DEFAULT &&
        isSaasHostAllowed({
          policy,
          isolatedBuild,
          saasWebBaseUrl: OKKEY_SAAS_WEB_BASE_URL,
        });
      const effectiveHostMode: ExtensionHostMode =
        saasAllowed && hostMode === "saas" && !policy.serverUrl ? "saas" : "self-hosted";
      const rawUrl = resolvePreferredServerUrl({
        policy,
        uiWebBaseUrl:
          effectiveHostMode === "saas" ? OKKEY_SAAS_WEB_BASE_URL : baseUrlInput,
      });
      const webBaseUrl = normalizeWebBaseUrl(rawUrl);
      assertServerUrlAllowedByManagedPolicy(webBaseUrl, policy);
      const apiBaseUrl = resolveApiBaseFromWebBase(webBaseUrl);
      // Reachability before PKCE / auth tab — avoids chrome-error:// and stuck signing-in.
      await probeWebBaseUrl(webBaseUrl);
      const previous = await readProfile();
      if (previous && previous.webBaseUrl !== webBaseUrl) {
        const priorToken = session?.access_token ?? null;
        const priorApiBase = previous.apiBaseUrl;
        const priorDeviceId = trust?.deviceId ?? (await readDeviceId());
        // Local wipe first so unlock / pending-save cannot survive a hung revoke.
        clearExtensionServerKeyShareMemory();
        await wipeAllExtensionData();
        if (priorToken) {
          const core = createCoreClient(priorApiBase, priorToken);
          await revokeExtensionDeviceBestEffort(core, priorDeviceId);
        }
      }
      const nextProfile: ExtensionProfile = {
        webBaseUrl,
        apiBaseUrl,
        updatedAt: Date.now(),
      };
      await writeProfile(nextProfile);
      await writeLastServer({
        hostMode: effectiveHostMode,
        webBaseUrl:
          effectiveHostMode === "self-hosted" ? webBaseUrl : OKKEY_SAAS_WEB_BASE_URL,
      });
      setProfile(nextProfile);

      const { state, codeVerifier, codeChallenge } = await createPkcePair();
      const redirectUri = getExtensionCallbackUrl();
      await writePkcePending({
        state,
        codeVerifier,
        redirectUri,
        webBaseUrl,
        apiBaseUrl,
        createdAt: Date.now(),
      });

      const startUrl = buildExtensionAuthStartUrl({
        webBaseUrl,
        redirectUri,
        state,
        codeChallenge,
      });
      await browser.tabs.create({ url: startUrl });
      setScreen("signing-in");
    } catch (err: unknown) {
      const message = formatServerUrlError(err);
      setError(message);
      toast.error(message);
      setScreen("server");
    } finally {
      setBusy(false);
    }
  };

  const lockVault = useCallback(() => {
    clearExtensionServerKeyShareMemory();
    wipeUnlockSecrets(unlockSecretsRef.current);
    unlockSecretsRef.current = null;
    setUnlockSecrets(null);
    setEncryptedPrivateKeyPayload(null);
    setSuggestLongerMasterPassword(false);
    void clearExtensionUnlockSession();
    setUnlockEpoch((n) => n + 1);
    setScreen("unlock");
  }, []);

  const dismissLongerMasterPasswordHint = useCallback(() => {
    if (session?.user_id) {
      writeShortMasterPasswordHintDismissed(localStorage, session.user_id);
    }
    setSuggestLongerMasterPassword(false);
  }, [session]);

  const onLogout = async () => {
    const priorProfile = profile;
    const priorSession = session;
    const priorDeviceId = trust?.deviceId ?? (await readDeviceId());
    wipeUnlockSecrets(unlockSecretsRef.current);
    unlockSecretsRef.current = null;
    setUnlockSecrets(null);
    setEncryptedPrivateKeyPayload(null);
    clearExtensionServerKeyShareMemory();
    // Wipe account/session state first; keep device signing keys unless revoke succeeds
    // so a failed revoke still allows proof-before-bind on the next login.
    await wipeAllExtensionData();
    await resetToServerAfterWipe();
    if (priorProfile && priorSession) {
      const core = createCoreClient(priorProfile.apiBaseUrl, priorSession.access_token);
      await revokeExtensionDeviceBestEffort(core, priorDeviceId);
      // Device row revoked — seed must not survive for a 409 re-register.
      await clearExtensionDeviceSigningKey();
    }
  };

  const onRetryRegistration = async () => {
    if (!profile || !session || retrying) {
      return;
    }
    setRetrying(true);
    try {
      const core = createCoreClient(profile.apiBaseUrl, session.access_token);
      const shareB64 = (await readExtensionVaultBundle(session.user_id))?.device_share_b64;
      const snapshot = await retryExtensionDeviceRegistration(
        core,
        shareB64,
        session.user_id,
      );
      await applyTrustSnapshot(snapshot, session.user_id);
    } catch (err: unknown) {
      const message = deviceTrustErrorMessage(err instanceof Error ? err.message : String(err), t);
      setError(message);
      toast.error(message);
      setScreen("error");
    } finally {
      setRetrying(false);
    }
  };

  /** Pending screen: claim a received approval again right away. */
  const onRetryClaim = async () => {
    if (!profile || !session || retrying) {
      return;
    }
    setRetrying(true);
    try {
      const core = createCoreClient(profile.apiBaseUrl, session.access_token);
      const snapshot = await pollExtensionDeviceTrust(core, trust?.deviceId ?? null);
      await applyTrustSnapshot(snapshot, session.user_id);
    } catch (err: unknown) {
      console.warn("[okkey] device approval retry failed", {
        name: err instanceof Error ? err.name : typeof err,
      });
      toast.error(t("web.devicePending.errorTitle"));
    } finally {
      setRetrying(false);
    }
  };

  /** Pending screen: publish a fresh one-time key so trusted devices can approve again. */
  const onRequestApprovalAgain = async () => {
    if (!profile || !session || retrying) {
      return;
    }
    setRetrying(true);
    try {
      const core = createCoreClient(profile.apiBaseUrl, session.access_token);
      const shareB64 = (await readExtensionVaultBundle(session.user_id))?.device_share_b64;
      const snapshot = await requestExtensionShareReapproval(core, {
        deviceShareB64: shareB64,
        userId: session.user_id,
      });
      await applyTrustSnapshot(snapshot, session.user_id);
    } catch (err: unknown) {
      console.warn("[okkey] device approval re-request failed", {
        name: err instanceof Error ? err.name : typeof err,
      });
      toast.error(t("web.devicePending.errorTitle"));
    } finally {
      setRetrying(false);
    }
  };

  const finishUnlockWithSecrets = useCallback(
    async (secrets: UnlockWithMasterPasswordResult) => {
      if (!profile || !session) {
        wipeUnlockSecrets(secrets);
        return false;
      }
      const core = createCoreClient(profile.apiBaseUrl, session.access_token);
      await ensureExtensionVaultBundle({
        core,
        userId: session.user_id,
        rewriteClearedDeviceShare: rewriteExtensionClearedDeviceShare(core, session.user_id),
      });
      const bundle = await readExtensionVaultBundle(session.user_id);
      if (!bundle?.encrypted_private_key?.payload) {
        wipeUnlockSecrets(secrets);
        toast.error(t("unlock.errorTitle"), { description: t("unlock.errorNoLocalVault") });
        return false;
      }
      let idleMs = vaultIdleLockMs;
      try {
        const account = await core.getAccountProfile();
        idleMs = await resolveExtensionIdleLockMs({
          userId: session.user_id,
          serverIdleLockSeconds: account.vault_idle_lock_seconds,
        });
        setVaultIdleLockMs(idleMs);
        const nextIdentity = {
          email: (account.email ?? "").trim(),
          firstName: (account.first_name ?? "").trim(),
          lastName: (account.last_name ?? "").trim(),
        };
        setIdentity(nextIdentity);
        await writeAccountIdentity(nextIdentity);
      } catch {
        /* keep previous idle / identity */
      }
      wipeUnlockSecrets(unlockSecretsRef.current);
      unlockSecretsRef.current = secrets;
      setUnlockSecrets(secrets);
      let identityPayload = bundle.encrypted_private_key.payload;
      try {
        const afterMlDsa = await upgradeExtensionMlDsaIdentity({
          core,
          userId: session.user_id,
          vaultKey: secrets.vaultKey,
          bundle,
        });
        const upgraded = await upgradeExtensionX25519Identity({
          core,
          userId: session.user_id,
          vaultKey: secrets.vaultKey,
          bundle: afterMlDsa,
        });
        identityPayload = upgraded.encrypted_private_key.payload;
      } catch {
        /* Unlock stays successful if the identity upgrade cannot run. */
      }
      setEncryptedPrivateKeyPayload(identityPayload);
      await persistExtensionUnlockSession({
        userId: session.user_id,
        secrets,
        idleLockMs: idleMs,
      });
      void applyExtensionStoredTheme();
      setScreen("vault");
      void browser.runtime.sendMessage({ type: AUTOFILL_MSG.unlocked }).catch(() => {
        /* best-effort */
      });
      void buildVaultUnlockAttestation({
        userId: session.user_id,
        vaultKey: secrets.vaultKey,
        encryptedPrivateKeyPayloadB64: identityPayload,
      })
        .then((attestation) => core.recordVaultUnlock(attestation))
        .catch(() => {
          /* best-effort */
        });
      return true;
    },
    [profile, session, t, vaultIdleLockMs],
  );

  const onDeviceUnlockSecrets = useCallback(
    async (secrets: UnlockWithMasterPasswordResult) => {
      setSuggestLongerMasterPassword(false);
      return finishUnlockWithSecrets(secrets);
    },
    [finishUnlockWithSecrets],
  );

  const onMasterPasswordUnlock = useCallback(
    async (masterPassword: string) => {
      if (!profile || !session) {
        return;
      }
      if (!masterPassword.trim()) {
        toast.error(t("unlock.errorTitle"), { description: t("unlock.errorIncorrectPassword") });
        return;
      }
      try {
        const core = createCoreClient(profile.apiBaseUrl, session.access_token);
        const unlocked = await unlockExtensionVault({
          core,
          userId: session.user_id,
          masterPassword,
        });
        if (!unlocked.ok) {
          const description =
            unlocked.reason === "server_share_unavailable"
              ? t("unlock.errorServerShareUnavailable")
              : unlocked.reason === "no_bundle"
                ? t("unlock.errorNoLocalVault")
                : t("unlock.errorIncorrectPassword");
          toast.error(t("unlock.errorTitle"), { description });
          return;
        }
        setSuggestLongerMasterPassword(
          shouldSuggestLongerMasterPassword({
            passwordLength: masterPassword.length,
            dismissed: readShortMasterPasswordHintDismissed(localStorage, session.user_id),
          }),
        );
        await finishUnlockWithSecrets(unlocked.secrets);
      } catch (err: unknown) {
        if (err instanceof UnsupportedIdentityBundleError || isClientUpgradeRequiredError(err)) {
          toast.error(t("clientUpgrade.title"), { description: t("clientUpgrade.body") });
          return;
        }
        toast.error(t("unlock.errorTitle"), {
          description: formatExtensionPopupError(err, t),
        });
      }
    },
    [finishUnlockWithSecrets, profile, session, t],
  );

  const shellLogo = <OkkeyLogoMark className="h-[60px] w-[61px]" />;
  const vaultCore = useMemo(() => {
    if (!profile || !session) {
      return null;
    }
    return createCoreClient(profile.apiBaseUrl, session.access_token);
  }, [profile, session]);
  const identityBar =
    identity || session ? (
      <AccountUserBar
        email={identity?.email ?? ""}
        firstName={identity?.firstName ?? ""}
        lastName={identity?.lastName ?? ""}
        signOutLabel={t("unlock.signOut")}
        onSignOut={() => void onLogout()}
      />
    ) : null;

  if (screen === "loading") {
    return (
      <PopupFrame>
        <AuthShell compact hideHeader topRight={languageSelect}>
          <div className="flex items-center justify-center" role="status" aria-busy="true">
            <Spinner />
          </div>
        </AuthShell>
      </PopupFrame>
    );
  }

  if (screen === "server") {
    return (
      <PopupFrame>
        <TooltipProvider delayDuration={200}>
          <AuthShell
            compact
            logo={shellLogo}
            title={t("auth.email.title")}
            description={t("auth.extension.description")}
            topRight={languageSelect}
          >
            <form className="flex w-full flex-col gap-4" onSubmit={(e) => void onSaveServerAndLogin(e)}>
              {enableSaasSignin ? (
                <div
                  className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-secondary/60 p-1"
                  role="tablist"
                  aria-label={t("auth.extension.hostModeLabel")}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={hostMode === "saas"}
                    className={cn(
                      "rounded-md px-3 py-2 text-sm font-medium transition-colors",
                      hostMode === "saas"
                        ? "bg-background text-foreground shadow-sm dark:border dark:border-[color:var(--accent-active)] dark:shadow-none dark:hover:bg-background"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => {
                      setHostMode("saas");
                      setBaseUrlInput(OKKEY_SAAS_WEB_BASE_URL);
                    }}
                  >
                    {t("auth.extension.hostSaas")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={hostMode === "self-hosted"}
                    className={cn(
                      "rounded-md px-3 py-2 text-sm font-medium transition-colors",
                      hostMode === "self-hosted"
                        ? "bg-background text-foreground shadow-sm dark:border dark:border-[color:var(--accent-active)] dark:shadow-none dark:hover:bg-background"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => {
                      setHostMode("self-hosted");
                      void (async () => {
                        const last = await readLastServer();
                        if (
                          last?.hostMode === "self-hosted" &&
                          last.webBaseUrl &&
                          (baseUrlInput === OKKEY_SAAS_WEB_BASE_URL || !baseUrlInput.trim())
                        ) {
                          setBaseUrlInput(last.webBaseUrl);
                        } else if (baseUrlInput === OKKEY_SAAS_WEB_BASE_URL) {
                          setBaseUrlInput("");
                        }
                      })();
                    }}
                  >
                    {t("auth.extension.hostSelfHosted")}
                  </button>
                </div>
              ) : null}

              {hostMode === "self-hosted" || !enableSaasSignin ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-1.5">
                    <label className="text-xs font-medium text-muted-foreground" htmlFor="base-url">
                      {t("auth.extension.labelServerUrl")}
                    </label>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex size-4 items-center justify-center text-muted-foreground hover:text-foreground"
                          aria-label={t("auth.extension.serverUrlTooltip")}
                        >
                          <ServerUrlHelpIcon className="size-3.5" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-[240px]">
                        {t("auth.extension.serverUrlTooltip")}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                  <Input
                    ref={serverUrlInputRef}
                    id="base-url"
                    value={baseUrlInput}
                    onChange={(e) => setBaseUrlInput(e.target.value)}
                    placeholder="https://okkey.example.com"
                    autoComplete="off"
                    spellCheck={false}
                    readOnly={serverUrlLockedByPolicy || undefined}
                    aria-readonly={serverUrlLockedByPolicy || undefined}
                  />
                </div>
              ) : null}

              <Button type="submit" className="w-full" disabled={busy} aria-busy={busy || undefined}>
                {busy ? <Spinner className="size-4" /> : null}
                {t("auth.email.submit")}
              </Button>
            </form>
          </AuthShell>
        </TooltipProvider>
      </PopupFrame>
    );
  }

  if (screen === "signing-in") {
    return (
      <PopupFrame>
        <AuthShell compact hideHeader topRight={languageSelect}>
          <div className="flex flex-col items-center gap-4">
          <div className="flex items-center justify-center" role="status" aria-busy="true">
            <Spinner />
          </div>
          <div className="flex w-full flex-col gap-2">
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={() => {
                void (async () => {
                  const nextSession = await readSession();
                  const nextProfile = await readProfile();
                  if (nextSession && nextProfile) {
                    setSession(nextSession);
                    setProfile(nextProfile);
                    await refreshTrust(
                      nextProfile.apiBaseUrl,
                      nextSession.access_token,
                      nextSession.user_id,
                    );
                  }
                })();
              }}
            >
              {t("auth.extension.signingInContinue")}
            </Button>
            <Button type="button" variant="ghost" className="w-full" onClick={() => setScreen("server")}>
              {t("auth.extension.signingInBack")}
            </Button>
          </div>
          </div>
        </AuthShell>
      </PopupFrame>
    );
  }

  if (screen === "pending" || screen === "blocked" || screen === "rejected") {
    const blocked = screen === "blocked";
    const rejected = screen === "rejected";
    const title = blocked
      ? t("web.devicePending.blockedTitle")
      : rejected
        ? t("web.devicePending.rejectedTitle")
        : t("web.devicePending.title");
    const description = blocked
      ? t("web.devicePending.blockedBody")
      : rejected
        ? t("web.devicePending.rejectedBody")
        : undefined;
    const handoffNoticeKey = passkeyHandoffNoticeKey(handoffNotice);

    return (
      <PopupFrame>
        <AuthShell
          compact
          logo={shellLogo}
          title={title}
          description={description}
          topRight={languageSelect}
        >
          <div className="flex w-full flex-col gap-6">
            {identityBar}

            {screen === "pending" ? (
              <div className="flex w-full flex-col items-center gap-6">
                <div
                  className="flex items-center justify-center gap-2 text-sm text-muted-foreground"
                  role="status"
                  aria-busy="true"
                >
                  <Spinner className="size-4" />
                  <span>{t("web.devicePending.waiting")}</span>
                </div>
                <p className="okkey-body text-center text-sm text-muted-foreground">
                  {trust?.needsShareReapproval
                    ? t("web.devicePending.shareDeliveryReset")
                    : t("web.devicePending.bodyCompact")}
                </p>
                {trust?.claimError ? (
                  <div className="flex w-full flex-col gap-3" role="alert">
                    <p className="text-center text-sm text-destructive">
                      {t("extension.devicePending.claimFailed")}
                    </p>
                    <Button
                      type="button"
                      className="w-full"
                      disabled={retrying}
                      aria-busy={retrying || undefined}
                      onClick={() => void onRetryClaim()}
                    >
                      {retrying ? <Spinner className="size-4" /> : null}
                      {t("web.devicePending.errorRetry")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full"
                      disabled={retrying}
                      onClick={() => void onRequestApprovalAgain()}
                    >
                      {t("web.devicePending.retry")}
                    </Button>
                  </div>
                ) : null}
                {trust?.deviceId ? (
                  <div className="flex w-full flex-col gap-3">
                    <Button
                      type="button"
                      className="w-full"
                      disabled={handoffNotice === "opening" || handoffNotice === "waiting"}
                      onClick={() => void onPasskeyHandoff()}
                    >
                      {handoffNotice === "opening" || handoffNotice === "waiting" ? (
                        <Spinner className="size-4" />
                      ) : null}
                      {handoffNotice === "opening" || handoffNotice === "waiting"
                        ? t("web.devicePending.passkeyBusy")
                        : t("web.devicePending.passkeyApprove")}
                    </Button>
                    {handoffNoticeKey ? (
                      <p className="text-center text-sm text-muted-foreground" role="status">
                        {t(handoffNoticeKey)}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {blocked ? (
              <p className="text-center text-sm text-muted-foreground">
                {trust?.blockedUntil
                  ? t("web.devicePending.blockedUntil", {
                      date: formatAbsoluteDate(trust.blockedUntil, locale),
                    })
                  : t("web.devicePending.blockedForever")}
              </p>
            ) : null}

            {rejected ? (
              <Button
                type="button"
                disabled={retrying}
                aria-busy={retrying || undefined}
                onClick={() => void onRetryRegistration()}
              >
                {retrying ? <Spinner className="size-4" /> : null}
                {t("web.devicePending.retry")}
              </Button>
            ) : null}
          </div>
        </AuthShell>
      </PopupFrame>
    );
  }

  if (screen === "error") {
    const deviceCheckFailed = trust?.status === "error" && !trust.needsRecovery;
    const recoveryRequired = trust?.status === "error" && trust.needsRecovery === true;
    return (
      <PopupFrame>
        <AuthShell
          compact
          logo={shellLogo}
          topRight={languageSelect}
          title={deviceCheckFailed ? t("web.devicePending.errorTitle") : undefined}
          description={
            deviceCheckFailed
              ? t("web.devicePending.errorBody")
              : recoveryRequired
                ? t("web.devicePending.recoveryRequiredBody")
                : undefined
          }
        >
          <div className="flex w-full flex-col gap-3">
            {deviceCheckFailed && profile && session ? (
              <Button
                type="button"
                className="w-full"
                disabled={retrying}
                aria-busy={retrying || undefined}
                onClick={() => {
                  void (async () => {
                    setRetrying(true);
                    try {
                      await refreshTrust(
                        profile.apiBaseUrl,
                        session.access_token,
                        session.user_id,
                      );
                    } finally {
                      setRetrying(false);
                    }
                  })();
                }}
              >
                {retrying ? <Spinner className="size-4" /> : null}
                {t("web.devicePending.errorRetry")}
              </Button>
            ) : null}
            {recoveryRequired && profile ? (
              <Button
                type="button"
                className="w-full"
                onClick={() => {
                  void browser.tabs.create({ url: accountRestorePageUrl(profile.webBaseUrl) });
                }}
              >
                {t("web.devicePending.recoveryRequiredCta")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant={deviceCheckFailed || recoveryRequired ? "outline" : "default"}
              className="w-full"
              onClick={() => {
                void (async () => {
                  await wipeLocalAndReset();
                  setError(null);
                })();
              }}
            >
              {t("auth.extension.signingInBack")}
            </Button>
          </div>
        </AuthShell>
      </PopupFrame>
    );
  }

  if (screen === "vault" && profile && session && unlockSecrets && encryptedPrivateKeyPayload && vaultCore) {
    return (
      <PopupFrame>
        <VaultPopup
          key={`vault-${vaultReloadEpoch}`}
          core={vaultCore}
          userId={session.user_id}
          accessToken={session.access_token}
          apiBaseUrl={profile.apiBaseUrl}
          webBaseUrl={profile.webBaseUrl}
          secrets={unlockSecrets}
          encryptedPrivateKeyPayload={encryptedPrivateKeyPayload}
          identity={identity}
          locale={locale}
          onLocaleChange={onLocaleChange}
          signOutLabel={t("unlock.signOut")}
          onSignOut={() => void onLogout()}
          onUnauthorized={() => void wipeLocalAndReset()}
          onChangeServer={() => void onLogout()}
          onLock={lockVault}
          idleLockMs={vaultIdleLockMs}
          onIdleLockMsChange={(ms) => {
            setVaultIdleLockMs(ms);
            if (session && unlockSecrets) {
              void persistExtensionUnlockSession({
                userId: session.user_id,
                secrets: unlockSecrets,
                idleLockMs: ms,
              });
            }
          }}
          suggestLongerMasterPassword={suggestLongerMasterPassword}
          onDismissLongerMasterPasswordHint={dismissLongerMasterPasswordHint}
          t={t}
        />
      </PopupFrame>
    );
  }

  return (
    <PopupFrame>
      <AuthShell compact logo={shellLogo} title={t("unlock.title")} topRight={languageSelect}>
        {session ? (
          <ExtensionUnlockForm
            userId={session.user_id}
            identityBar={identityBar}
            biometricEnabled={biometricEnabled}
            hasBioWrap={hasBioWrap}
            pinEnabled={pinEnabled}
            hasPinWrap={hasPinWrap}
            unlockEpoch={unlockEpoch}
            t={t}
            onUnlocked={onDeviceUnlockSecrets}
            onMasterPasswordUnlock={onMasterPasswordUnlock}
          />
        ) : null}
      </AuthShell>
    </PopupFrame>
  );
}

function passkeyHandoffNoticeKey(
  notice: "opening" | PasskeyHandoffStored["status"] | "error" | null,
): string | null {
  switch (notice) {
    case "opening":
    case "waiting":
      return "web.devicePending.passkeyHandoff.waiting";
    case "confirmed":
      return "web.devicePending.passkeyHandoff.confirmed";
    case "rejected":
      return "web.devicePending.passkeyHandoff.rejected";
    case "expired":
      return "web.devicePending.passkeyHandoff.expired";
    case "timeout":
      return "web.devicePending.passkeyHandoff.timeout";
    case "error":
      return "web.devicePending.passkeyHandoff.openFailed";
    default:
      return null;
  }
}

function PopupFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative h-[450px] w-[600px] overflow-hidden">
      <Toaster />
      {children}
    </div>
  );
}
