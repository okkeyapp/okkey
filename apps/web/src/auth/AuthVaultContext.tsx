import {
  MASTER_PASSWORD_POLICY_VERSION,
  masterPasswordMeetsNewPasswordPolicy,
  readShortMasterPasswordHintDismissed,
  shouldSuggestLongerMasterPassword,
  writeShortMasterPasswordHintDismissed,
  type AccessTokenResponseDto,
  type DeviceApprovalStatusResponseDto,
  type DeviceListItemDto,
} from "@okkey/types";
import { ApiRequestError, isClientUpgradeRequiredError } from "@okkey/api";
import { AuthClient } from "@okkey/auth";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Context,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  buildVaultUnlockAttestation,
  decryptUserIdentityFromEncryptedBlob,
  UnsupportedIdentityBundleError,
  reconstructVaultKeyWithMasterPassword,
  rebalanceServerShareForNewPassword,
  derivePasswordShareC,
  wipeBytes,
} from "@okkey/crypto";
import {
  beginServerKeyShareFetch,
  clearRememberedServerKeyShares,
  commitFetchedServerKeyShare,
  ensureMlDsaIdentityOnUnlock,
  ensureX25519IdentityOnUnlock,
  mergeDeviceShareFromServer,
  rememberServerKeyShare,
} from "@okkey/vault";

import { createAuthSdk, createAuthenticatedCoreClient, createPublicApiClient } from "../api/client";
import { clearSettingsPopupCache } from "../components/settings/settingsPopupCache";
import { migratePersonalFoldersAfterPasswordChange } from "../folders/migratePersonalFoldersAfterPasswordChange";
import { accountLockWithRedirectQuery } from "../routes/paths";
import { base64ToBytes, bytesToBase64 } from "./base64";
import { enrollLoginVerifierIfMissing, loginKeyBase64 } from "./loginKeyWire";
import { openBundleDeviceShare } from "./openDeviceShare";
import { getOrCreateDeviceFingerprint } from "./deviceFingerprint";
import { clearDeviceSigningKey } from "./deviceSigningKey";
import {
  clearDeviceApprovalStatus,
  clearDeviceApprovalStatusIfCurrent,
  fetchDeviceApprovalStatus,
  readDeviceApprovalStatus,
  rememberDeviceApprovalStatus,
  retryDeviceApprovalRequest,
  trustFromApprovalStatus,
} from "./deviceApprovalStatus";
import {
  clearBoundDeviceSession,
  pollDeviceTrust,
  registerCurrentBrowserDevice,
  resolveDeviceTrust,
  type DeviceTrustStatus,
} from "./deviceTrust";
import {
  clearPendingVaultBundle,
  clearVaultBundleSessionMirror,
  mapVaultUnlockBootstrapToStored,
  migrateLegacyVaultBundleToUser,
  readVaultBundle,
  writeVaultBundle,
  type StoredVaultBundle,
} from "./localVaultBundle";
import {
  bridgeLocalProfileAfterLogin,
  clearSessionLocalProfile,
  readLocalProfile,
  writeLocalProfile,
  type LocalProfile,
} from "./localProfileStorage";
import { normalizeAccountProfileWire } from "./normalizeAccountProfileWire";
import {
  clearPendingLoginMasterPassword,
  hasPendingLoginMasterPassword,
  retainPendingLoginMasterPassword,
  subscribePendingLoginMasterPassword,
  takePendingLoginMasterPassword,
} from "./pendingLoginMasterPassword";
import { decidePostLoginAutoUnlock } from "./postLoginAutoUnlock";
import {
  clearStoredSession,
  readStoredSession,
  writeStoredSession,
} from "./sessionAuthStorage";
import { clearStoredCurrentWorkspaceId } from "./workspaceStorage";
import { clearDeviceUnlockSecrets } from "./vaultDeviceUnlockStore";
import { patchVaultDevicePrefs, readVaultDevicePrefs } from "./vaultDevicePrefs";
import { resolveUnlockServerShare } from "./resolveUnlockServerShare";
import { scheduleClipboardClearAfterCopy } from "./vaultClipboardClear";
import { DEFAULT_VAULT_IDLE_LOCK_MS, vaultIdleLockMsFromServerSeconds } from "./vaultIdleLockMs";
import {
  clearVaultUnlockSession,
  readInitialTabVaultSession,
  vaultIdleExceeded,
} from "./vaultUnlockSessionStorage";
export const DEFAULT_IDLE_MS = DEFAULT_VAULT_IDLE_LOCK_MS;

export type MasterPasswordUnlockResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "no_bundle"
        | "rejected"
        | "server_share_unavailable"
        | "device_share_unavailable"
        | "upgrade_required";
    };

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left[i]! ^ right[i]!;
  }
  return diff === 0;
}

export type AuthVaultContextValue = {
  accessToken: string | null;
  userId: string | null;
  vaultUnlocked: boolean;
  /** 32-byte password share C while vault is unlocked (for workspace personal metadata key). */
  passwordShareC: Uint8Array | null;
  /** 32-byte account vault key while unlocked (personal vault item encryption). */
  vaultKey: Uint8Array | null;
  pendingEmail: string | null;
  emailChallengeId: string | null;
  /** ISO time from last start/resend until another resend is allowed */
  emailResendAvailableAt: string | null;
  /**
   * From `/auth/email/start`. False when this server cannot deliver mail.
   * Null until that response is stored. No other mail configuration is kept here.
   */
  emailDeliverable: boolean | null;
  registrationAuthStateId: string | null;
  twoFactorAuthStateId: string | null;
  authClient: AuthClient;
  profile: LocalProfile | null;
  setEmailChallenge: (
    email: string,
    challengeId: string,
    resendAvailableAt?: string,
    emailDeliverable?: boolean,
  ) => void;
  /** Clears OTP / resend state after login or registration (profile email is unchanged). */
  clearEmailLoginFlow: () => void;
  setRegistrationAuthStateId: (id: string | null) => void;
  setTwoFactorAuthStateId: (id: string | null) => void;
  applyAccessTokenResponse: (dto: AccessTokenResponseDto) => void;
  logout: (options?: { wipeDeviceKey?: boolean }) => void;
  lockVault: () => void;
  touchActivity: () => void;
  saveVaultBundle: (bundle: StoredVaultBundle) => void;
  updateLocalProfile: (patch: { email?: string; firstName?: string | null; lastName?: string | null }) => void;
  tryUnlockWithMasterPassword: (masterPassword: string) => Promise<MasterPasswordUnlockResult>;
  /**
   * Keep the master password in RAM across login completion (including 2FA) so a
   * trusted device can unlock without prompting again. Never persists.
   */
  retainLoginMasterPasswordForAutoUnlock: (masterPassword: string) => void;
  /** Wipe any retained login master password (cancel, pending device, errors). */
  clearLoginMasterPasswordForAutoUnlock: () => void;
  /**
   * True while a post-login auto-unlock is waiting on device trust / bundle load
   * or an unlock attempt is in flight. Protected routes should keep showing a
   * spinner instead of bouncing to `/account/lock`.
   */
  postLoginVaultUnlockPending: boolean;
  /** Server or local key format says this build must be updated. */
  clientUpgradeRequired: boolean;
  /** Re-fetch A+B from server when local vault bundle is missing (trusted device). */
  ensureVaultBundleForUnlock: () => Promise<boolean>;
  /** Apply unlock material from PIN / biometric unwrap (VaultKey + C already verified). */
  applyUnlockedSecrets: (vaultKey: Uint8Array, passwordShareC: Uint8Array) => void;
  /** Verify master password without changing unlock state (for section re-auth). */
  verifyMasterPassword: (masterPassword: string) => Promise<boolean | "upgrade_required">;
  changeMasterPassword: (input: {
    oldPassword: string;
    newPassword: string;
    workspaceIds: string[];
  }) => Promise<{ ok: true; masterPasswordChangedAt: string } | { ok: false; error: string }>;
  /**
   * Set only after a master-password unlock when the typed password is shorter
   * than the current minimum. PIN, biometrics, and session restore leave this false.
   */
  suggestLongerMasterPassword: boolean;
  dismissLongerMasterPasswordHint: () => void;
  setVaultIdleLockMs: (ms: number) => void;
  masterPasswordChangedAt: string | null;
  hasVaultBundle: boolean;
  /** While true, split-key is being fetched from the API after an empty local vault bundle. */
  vaultUnlockBootstrapLoading: boolean;
  /** Idle interval before vault locks (ms), from device-local prefs (migrated from server once). */
  vaultIdleLockMs: number;
  /** Current browser device trust vs account devices (gates unlock). */
  deviceTrustStatus: DeviceTrustStatus | "idle";
  /** When status is blocked; null means permanently blocked. */
  deviceBlockedUntil: string | null;
  /** Server device id for this browser when known. */
  currentDeviceId: string | null;
  /** Trusted devices that can approve a pending login on this browser. */
  deviceApprovers: DeviceListItemDto[];
  /**
   * Sole trusted device lost its signing seed — approval is impossible;
   * user must restore via account recovery.
   */
  deviceNeedsRecovery: boolean;
  deviceShareReapproval: boolean;
  /** Re-check pending/rejected device status (poll helper for wait UI). */
  refreshDeviceTrust: () => Promise<void>;
  /** Force local blocked state (e.g. recovery closed_reason=blocked before poll catches up). */
  markDeviceBlockedForever: () => void;
  /** After rejection: register again and wait for a new approval. */
  retryDeviceRegistration: () => Promise<void>;
  /**
   * The vault session is gone, but this browser still holds the approval-status
   * credential and can show rejected or blocked without signing in again.
   */
  deviceApprovalWatch: boolean;
};

/**
 * HMR-safe Context identity. Vite Fast Refresh can re-evaluate this module while
 * children still hold a stale module binding; a new createContext() then makes
 * useAuthVault() miss the Provider ("must be used within AuthVaultProvider").
 * Pin the Context object on globalThis (and import.meta.hot.data) so Provider and
 * consumers always share the same identity across soft refreshes.
 */
const AUTH_VAULT_CONTEXT_GLOBAL_KEY = "__okkey_AuthVaultContext__" as const;

type AuthVaultContextGlobal = typeof globalThis & {
  [AUTH_VAULT_CONTEXT_GLOBAL_KEY]?: Context<AuthVaultContextValue | null>;
};

function createAuthVaultContext(): Context<AuthVaultContextValue | null> {
  const fromHot = import.meta.hot?.data?.authVaultContext as
    | Context<AuthVaultContextValue | null>
    | undefined;
  if (fromHot) {
    return fromHot;
  }
  const g = globalThis as AuthVaultContextGlobal;
  if (!g[AUTH_VAULT_CONTEXT_GLOBAL_KEY]) {
    g[AUTH_VAULT_CONTEXT_GLOBAL_KEY] = createContext<AuthVaultContextValue | null>(null);
  }
  return g[AUTH_VAULT_CONTEXT_GLOBAL_KEY];
}

const AuthVaultContext = createAuthVaultContext();

if (import.meta.hot) {
  // Vitest may expose `import.meta.hot` without initializing `.data`.
  import.meta.hot.data ??= {};
  import.meta.hot.data.authVaultContext = AuthVaultContext;
  (globalThis as AuthVaultContextGlobal)[AUTH_VAULT_CONTEXT_GLOBAL_KEY] = AuthVaultContext;
}

function useActivityListeners(touch: () => void): void {
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible") {
        touch();
      }
    };
    const opts = { capture: true };
    window.addEventListener("pointerdown", touch, opts);
    window.addEventListener("keydown", touch, opts);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pointerdown", touch, opts);
      window.removeEventListener("keydown", touch, opts);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [touch]);
}

function deviceApproversEqual(a: DeviceListItemDto[], b: DeviceListItemDto[]): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.device_id !== right.device_id ||
      left.device_name !== right.device_name ||
      left.status !== right.status ||
      left.platform !== right.platform ||
      left.is_current !== right.is_current ||
      left.approval_expires_at !== right.approval_expires_at ||
      left.blocked_until !== right.blocked_until
    ) {
      return false;
    }
  }
  return true;
}

function IdleLockWatcher({
  enabled,
  idleMs,
  lastActivityRef,
  onIdle,
}: {
  enabled: boolean;
  idleMs: number;
  lastActivityRef: React.MutableRefObject<number>;
  onIdle: () => void;
}) {
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const id = window.setInterval(() => {
      if (vaultIdleExceeded(lastActivityRef.current, idleMs)) {
        onIdle();
      }
    }, 3000);
    return () => window.clearInterval(id);
  }, [enabled, idleMs, lastActivityRef, onIdle]);
  return null;
}

function VaultIdleLockBridge({
  accessToken,
  userId,
  vaultUnlocked,
  vaultIdleLockMs,
  lockVault,
  touchActivity,
  lastActivityRef,
}: {
  accessToken: string | null;
  userId: string | null;
  vaultUnlocked: boolean;
  vaultIdleLockMs: number;
  lockVault: () => void;
  touchActivity: () => void;
  lastActivityRef: MutableRefObject<number>;
}) {
  const navigate = useNavigate();
  const location = useLocation();

  useActivityListeners(touchActivity);

  const navigateToLock = useCallback(() => {
    if (!accessToken || !vaultUnlocked) {
      return;
    }
    lockVault();
    const redirect = encodeURIComponent(`${location.pathname}${location.search}`);
    navigate(accountLockWithRedirectQuery(redirect), { replace: true });
  }, [accessToken, vaultUnlocked, lockVault, navigate, location.pathname, location.search]);

  const handleIdle = useCallback(() => {
    navigateToLock();
  }, [navigateToLock]);

  useEffect(() => {
    if (!accessToken || !vaultUnlocked || !userId) {
      return;
    }
    const onVis = () => {
      if (document.visibilityState !== "hidden") {
        return;
      }
      if (!readVaultDevicePrefs(userId).lockOnDeviceSleep) {
        return;
      }
      navigateToLock();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [accessToken, userId, vaultUnlocked, navigateToLock]);

  return (
    <IdleLockWatcher
      enabled={Boolean(accessToken && vaultUnlocked)}
      idleMs={vaultIdleLockMs}
      lastActivityRef={lastActivityRef}
      onIdle={handleIdle}
    />
  );
}

export function AuthVaultProvider({ children }: { children: ReactNode }) {
  const publicApi = useMemo(() => createPublicApiClient(), []);
  const authClient = useMemo(() => createAuthSdk(publicApi), [publicApi]);

  const [accessToken, setAccessToken] = useState<string | null>(() => readStoredSession()?.access_token ?? null);
  const [userId, setUserId] = useState<string | null>(() => readStoredSession()?.user_id ?? null);

  const [initialTabVault] = useState(() => {
    const uid = readStoredSession()?.user_id ?? null;
    if (!uid) {
      return {
        vaultKey: null as Uint8Array | null,
        passwordShareC: null as Uint8Array | null,
        lastActivityAt: Date.now(),
        unlocked: false,
      };
    }
    return readInitialTabVaultSession(uid);
  });

  const vaultKeyRef = useRef<Uint8Array | null>(initialTabVault.vaultKey);
  const passwordShareCRef = useRef<Uint8Array | null>(initialTabVault.passwordShareC);
  const lastActivityRef = useRef(initialTabVault.lastActivityAt);
  const vaultUnlockedRef = useRef(initialTabVault.unlocked);
  const [vaultUnlocked, setVaultUnlocked] = useState(initialTabVault.unlocked);
  const [passwordShareC, setPasswordShareC] = useState<Uint8Array | null>(initialTabVault.passwordShareC);
  const [vaultKey, setVaultKey] = useState<Uint8Array | null>(initialTabVault.vaultKey);
  const [vaultIdleLockMs, setVaultIdleLockMsState] = useState(DEFAULT_VAULT_IDLE_LOCK_MS);
  const [clientUpgradeRequired, setClientUpgradeRequired] = useState(false);
  const [masterPasswordChangedAt, setMasterPasswordChangedAt] = useState<string | null>(null);
  const [suggestLongerMasterPassword, setSuggestLongerMasterPassword] = useState(false);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [emailChallengeId, setEmailChallengeId] = useState<string | null>(null);
  const [emailResendAvailableAt, setEmailResendAvailableAt] = useState<string | null>(null);
  const [emailDeliverable, setEmailDeliverable] = useState<boolean | null>(null);
  const [registrationAuthStateId, setRegistrationAuthStateId] = useState<string | null>(null);
  const [twoFactorAuthStateId, setTwoFactorAuthStateIdState] = useState<string | null>(null);
  const [profile, setProfile] = useState<LocalProfile | null>(() =>
    readLocalProfile(readStoredSession()?.user_id ?? null),
  );

  const userIdRef = useRef<string | null>(readStoredSession()?.user_id ?? null);
  userIdRef.current = userId;
  const accessTokenRef = useRef<string | null>(readStoredSession()?.access_token ?? null);
  accessTokenRef.current = accessToken;

  const [vaultUnlockBootstrapLoading, setVaultUnlockBootstrapLoading] = useState(false);
  const [postLoginVaultUnlockPending, setPostLoginVaultUnlockPending] = useState(
    () => hasPendingLoginMasterPassword(),
  );
  const postLoginUnlockAttemptRef = useRef(0);
  const [deviceTrustStatus, setDeviceTrustStatus] = useState<DeviceTrustStatus | "idle">("idle");
  const [deviceApprovalWatch, setDeviceApprovalWatch] = useState(
    () => readDeviceApprovalStatus() !== null,
  );
  const followApprovalStatusRef = useRef<() => Promise<boolean>>(async () => false);
  const [deviceBlockedUntil, setDeviceBlockedUntil] = useState<string | null>(null);
  const [currentDeviceId, setCurrentDeviceId] = useState<string | null>(null);
  const [deviceApprovers, setDeviceApprovers] = useState<DeviceListItemDto[]>([]);
  const [deviceNeedsRecovery, setDeviceNeedsRecovery] = useState(false);
  const [deviceShareReapproval, setDeviceShareReapproval] = useState(false);
  const pendingDeviceIdRef = useRef<string | null>(null);
  const currentDeviceIdRef = useRef<string | null>(null);
  /** Sticky forever-block so poll cannot bounce back to unlock/restore. */
  const foreverBlockedRef = useRef(false);
  /** Filled after `logout` is defined; used by earlier effects that clear a dead session. */
  const logoutRef = useRef<() => void>(() => {});

  useEffect(() => {
    vaultUnlockedRef.current = vaultUnlocked;
  }, [vaultUnlocked]);

  const clearPasswordShareSecrets = useCallback(() => {
    if (passwordShareCRef.current) {
      wipeBytes(passwordShareCRef.current);
      passwordShareCRef.current = null;
    }
    setPasswordShareC(null);
  }, []);

  const clearVaultKeySecret = useCallback(() => {
    if (vaultKeyRef.current) {
      wipeBytes(vaultKeyRef.current);
      vaultKeyRef.current = null;
    }
    setVaultKey(null);
  }, []);

  useEffect(() => {
    if (!accessToken || !userId) {
      if (readDeviceApprovalStatus()) {
        return;
      }
      setDeviceTrustStatus("idle");
      setDeviceBlockedUntil(null);
      setCurrentDeviceId(null);
      currentDeviceIdRef.current = null;
      setDeviceApprovers([]);
      setDeviceNeedsRecovery(false);
      setDeviceShareReapproval(false);
      pendingDeviceIdRef.current = null;
      foreverBlockedRef.current = false;
      setDeviceApprovalWatch(false);
      setVaultUnlockBootstrapLoading(false);
      return;
    }

    let cancelled = false;
    setDeviceTrustStatus("checking");
    void (async () => {
      try {
        const client = createAuthenticatedCoreClient(accessToken);
        const snapshot = await resolveDeviceTrust(client, userId);
        if (cancelled) {
          return;
        }
        if (snapshot.status === "blocked" && snapshot.blockedUntil == null) {
          foreverBlockedRef.current = true;
        } else {
          foreverBlockedRef.current = false;
        }
        pendingDeviceIdRef.current =
          snapshot.status === "pending" ||
          snapshot.status === "rejected" ||
          snapshot.status === "blocked"
            ? snapshot.deviceId
            : snapshot.status === "trusted"
              ? null
              : pendingDeviceIdRef.current;
        setDeviceTrustStatus(snapshot.status);
        setDeviceBlockedUntil(
          snapshot.status === "blocked" ? (snapshot.blockedUntil ?? null) : null,
        );
        setCurrentDeviceId(snapshot.deviceId);
        currentDeviceIdRef.current = snapshot.deviceId;
        setDeviceApprovers(snapshot.approverDevices);
        setDeviceNeedsRecovery(snapshot.needsRecovery === true);
        setDeviceShareReapproval(snapshot.needsShareReapproval === true);
        if (snapshot.status === "blocked") {
          clearBoundDeviceSession();
          void clearDeviceSigningKey();
        }
      } catch (error: unknown) {
        if (cancelled) {
          return;
        }
        // A dead vault session can still follow this device via the approval-status
        // credential. Without that credential, go back to sign-in.
        if (error instanceof ApiRequestError && error.status === 401) {
          if (readDeviceApprovalStatus()) {
            clearBoundDeviceSession();
            clearStoredSession();
            setAccessToken(null);
            setDeviceApprovalWatch(true);
            const kept = await followApprovalStatusRef.current();
            if (!kept) {
              logoutRef.current();
            }
            return;
          }
          clearBoundDeviceSession();
          logoutRef.current();
          return;
        }
        setDeviceTrustStatus("error");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [accessToken, userId]);

  useEffect(() => {
    if (!accessToken || !userId) {
      setVaultUnlockBootstrapLoading(false);
      return;
    }
    if (deviceTrustStatus !== "trusted") {
      setVaultUnlockBootstrapLoading(deviceTrustStatus === "checking");
      return;
    }
    const existing = readVaultBundle(userId);
    if (existing) {
      // Device material is already local. Refresh A in the background and drop any
      // legacy persisted copy once the server answers. Do not block unlock UI.
      setVaultUnlockBootstrapLoading(false);
      const bundle = existing;
      void resolveUnlockServerShare({ userId, accessToken, bundle }).catch(() => {
        /* Offline: a legacy server share, when present, stays until the next online unlock. */
      });
      return;
    }

    setVaultUnlockBootstrapLoading(true);
    let cancelled = false;
    const begunAt = beginServerKeyShareFetch();
    void (async () => {
      try {
        const fp = getOrCreateDeviceFingerprint();
        const client = createAuthenticatedCoreClient(accessToken);
        const dto = await client.getVaultUnlockBootstrap(fp);
        if (cancelled) {
          return;
        }
        if (!commitFetchedServerKeyShare(userId, dto.server_key_share, begunAt)) {
          return;
        }
        const stored = mapVaultUnlockBootstrapToStored(dto);
        if (stored.device_share_b64.trim()) {
          writeVaultBundle(stored, userId);
        }
      } catch (error) {
        if (isClientUpgradeRequiredError(error)) {
          setClientUpgradeRequired(true);
        }
        /* No trusted device / offline — unlock stays without local bundle. */
      } finally {
        if (!cancelled) {
          setVaultUnlockBootstrapLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [accessToken, userId, deviceTrustStatus]);

  const ensureVaultBundleForUnlock = useCallback(async (): Promise<boolean> => {
    if (!accessToken || !userId) {
      return false;
    }
    if (readVaultBundle(userId)) {
      return true;
    }
    try {
      const fp = getOrCreateDeviceFingerprint();
      const client = createAuthenticatedCoreClient(accessToken);
      const dto = await client.getVaultUnlockBootstrap(fp);
      rememberServerKeyShare(userId, dto.server_key_share);
      const stored = mapVaultUnlockBootstrapToStored(dto);
      if (!stored.device_share_b64.trim()) {
        return false;
      }
      writeVaultBundle(stored, userId);
      return true;
    } catch (error) {
      if (isClientUpgradeRequiredError(error)) {
        setClientUpgradeRequired(true);
      }
      return false;
    }
  }, [accessToken, userId]);

  // GET /account/profile is allowed for pending sessions (display name only for
  // the device-pending bar). PATCH and vault still require a trusted device.
  useEffect(() => {
    if (!accessToken || !userId) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const client = createAuthenticatedCoreClient(accessToken);
        const raw = (await client.getAccountProfile()) as unknown;
        if (cancelled) {
          return;
        }
        const dto = normalizeAccountProfileWire(raw);
        if (!dto) {
          return;
        }
        // Keep the visitor's active UI locale (browser-detected or explicitly chosen).
        // Account profile locale must not overwrite it during login / device approval /
        // unlock — shared demo accounts often store locale "en".
        // Idle lock is device-local; migrate former server value once if unset on this device.
        const prefs = readVaultDevicePrefs(userId);
        if (typeof prefs.idleLockSeconds === "number" && Number.isFinite(prefs.idleLockSeconds)) {
          setVaultIdleLockMsState(vaultIdleLockMsFromServerSeconds(prefs.idleLockSeconds));
        } else {
          const migratedSeconds = dto.vault_idle_lock_seconds;
          patchVaultDevicePrefs(userId, { idleLockSeconds: Math.trunc(migratedSeconds) });
          setVaultIdleLockMsState(vaultIdleLockMsFromServerSeconds(migratedSeconds));
        }
        if (dto.master_password_changed_at) {
          setMasterPasswordChangedAt(dto.master_password_changed_at);
        }
        setProfile((prev) => {
          const fromServerFirst = dto.first_name ?? undefined;
          const fromServerLast = dto.last_name ?? undefined;
          const merged: LocalProfile = {
            email: dto.email || prev?.email || "",
            firstName: fromServerFirst ?? prev?.firstName,
            lastName: fromServerLast ?? prev?.lastName,
          };
          writeLocalProfile(merged, userId);
          return merged;
        });
      } catch {
        /* Offline or older API — keep profile from bridgeLocalProfile / session only. */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accessToken, userId, deviceTrustStatus]);

  // Prefer already-migrated local idle prefs as soon as userId is known (before profile fetch).
  useEffect(() => {
    if (!userId) {
      return;
    }
    const prefs = readVaultDevicePrefs(userId);
    if (typeof prefs.idleLockSeconds === "number" && Number.isFinite(prefs.idleLockSeconds)) {
      setVaultIdleLockMsState(vaultIdleLockMsFromServerSeconds(prefs.idleLockSeconds));
    }
  }, [userId]);

  const setEmailChallenge = useCallback((
    email: string,
    challengeId: string,
    resendAvailableAt?: string,
    emailDeliverableFlag?: boolean,
  ) => {
    setPendingEmail(email);
    setEmailChallengeId(challengeId);
    setEmailResendAvailableAt(resendAvailableAt ?? null);
    setEmailDeliverable(typeof emailDeliverableFlag === "boolean" ? emailDeliverableFlag : null);
  }, []);

  const clearEmailLoginFlow = useCallback(() => {
    clearPendingLoginMasterPassword();
    setPostLoginVaultUnlockPending(false);
    setPendingEmail(null);
    setEmailChallengeId(null);
    setEmailResendAvailableAt(null);
    setEmailDeliverable(null);
  }, []);

  const retainLoginMasterPasswordForAutoUnlock = useCallback((masterPassword: string) => {
    retainPendingLoginMasterPassword(masterPassword);
    setPostLoginVaultUnlockPending(true);
  }, []);

  const clearLoginMasterPasswordForAutoUnlock = useCallback(() => {
    clearPendingLoginMasterPassword();
    setPostLoginVaultUnlockPending(false);
  }, []);

  useEffect(() => {
    return subscribePendingLoginMasterPassword(() => {
      setPostLoginVaultUnlockPending(
        hasPendingLoginMasterPassword() || postLoginUnlockAttemptRef.current > 0,
      );
    });
  }, []);

  const applyAccessTokenResponse = useCallback((dto: AccessTokenResponseDto) => {
    userIdRef.current = dto.user_id;
    accessTokenRef.current = dto.access_token;
    writeStoredSession({
      access_token: dto.access_token,
      user_id: dto.user_id,
      expires_at: dto.expires_at,
    });
    clearVaultKeySecret();
    clearPasswordShareSecrets();
    vaultUnlockedRef.current = false;
    setVaultUnlocked(false);
    setAccessToken(dto.access_token);
    setUserId(dto.user_id);
    setVaultIdleLockMsState(DEFAULT_VAULT_IDLE_LOCK_MS);
    clearRememberedServerKeyShares();
    migrateLegacyVaultBundleToUser(dto.user_id);
    const merged = bridgeLocalProfileAfterLogin(dto.user_id);
    if (merged) {
      setProfile(merged);
    }
    lastActivityRef.current = Date.now();
  }, [clearPasswordShareSecrets, clearVaultKeySecret]);

  const logout = useCallback((options?: { wipeDeviceKey?: boolean }) => {
    if (options?.wipeDeviceKey) {
      void clearDeviceSigningKey();
    }
    const workspaceUserId = userIdRef.current;
    if (workspaceUserId) {
      clearStoredCurrentWorkspaceId(workspaceUserId);
    }
    userIdRef.current = null;
    accessTokenRef.current = null;
    clearRememberedServerKeyShares();
    clearVaultUnlockSession();
    clearStoredSession();
    clearDeviceApprovalStatus();
    clearSessionLocalProfile();
    clearVaultBundleSessionMirror();
    clearPendingVaultBundle();
    clearBoundDeviceSession();
    clearPendingLoginMasterPassword();
    postLoginUnlockAttemptRef.current = 0;
    setPostLoginVaultUnlockPending(false);
    setAccessToken(null);
    setUserId(null);
    vaultUnlockedRef.current = false;
    setVaultUnlocked(false);
    clearVaultKeySecret();
    clearPasswordShareSecrets();
    setPendingEmail(null);
    setEmailChallengeId(null);
    setEmailResendAvailableAt(null);
    setEmailDeliverable(null);
    setRegistrationAuthStateId(null);
    setTwoFactorAuthStateIdState(null);
    setProfile(null);
    setVaultIdleLockMsState(DEFAULT_VAULT_IDLE_LOCK_MS);
    setSuggestLongerMasterPassword(false);
    setDeviceTrustStatus("idle");
    setDeviceApprovalWatch(false);
    setDeviceBlockedUntil(null);
    setCurrentDeviceId(null);
    currentDeviceIdRef.current = null;
    setDeviceApprovers([]);
    setDeviceNeedsRecovery(false);
    setDeviceShareReapproval(false);
    pendingDeviceIdRef.current = null;
    foreverBlockedRef.current = false;
    clearSettingsPopupCache();
  }, [clearPasswordShareSecrets, clearVaultKeySecret]);
  logoutRef.current = logout;

  const lockVault = useCallback(() => {
    clearRememberedServerKeyShares();
    clearVaultUnlockSession();
    clearVaultKeySecret();
    clearPasswordShareSecrets();
    vaultUnlockedRef.current = false;
    setVaultUnlocked(false);
    setSuggestLongerMasterPassword(false);
    clearSettingsPopupCache();
  }, [clearPasswordShareSecrets]);

  const touchActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
  }, []);

  useEffect(() => {
    if (!accessToken || !userId || !vaultUnlocked) {
      return;
    }
    if (vaultIdleExceeded(lastActivityRef.current, vaultIdleLockMs)) {
      lockVault();
    }
  }, [accessToken, userId, vaultUnlocked, vaultIdleLockMs, lockVault]);

  useEffect(() => {
    const onCopy = (event: Event) => {
      const detail =
        event instanceof CustomEvent ? (event as CustomEvent<{ text?: unknown }>).detail : undefined;
      const text = typeof detail?.text === "string" ? detail.text : undefined;
      scheduleClipboardClearAfterCopy(userIdRef.current, text);
    };
    window.addEventListener("okkey:sensitive-clipboard", onCopy);
    return () => window.removeEventListener("okkey:sensitive-clipboard", onCopy);
  }, []);

  const saveVaultBundle = useCallback(
    (bundle: StoredVaultBundle) => {
      writeVaultBundle(bundle, userId);
    },
    [userId],
  );

  const updateLocalProfile = useCallback((patch: { email?: string; firstName?: string | null; lastName?: string | null }) => {
    setProfile((prev) => {
      const next: LocalProfile = {
        email: patch.email ?? prev?.email ?? "",
        firstName: Object.prototype.hasOwnProperty.call(patch, "firstName")
          ? patch.firstName ?? undefined
          : prev?.firstName,
        lastName: Object.prototype.hasOwnProperty.call(patch, "lastName")
          ? patch.lastName ?? undefined
          : prev?.lastName,
      };
      if (next.email) {
        writeLocalProfile(next, userIdRef.current);
        return next;
      }
      return prev;
    });
  }, []);

  const upgradeIdentityKeys = useCallback(
    async (vaultKey: Uint8Array) => {
      if (!userId || !accessToken) {
        return;
      }
      let bundle = readVaultBundle(userId);
      if (!bundle) {
        return;
      }
      const token = accessToken;
      const uid = userId;
      const readLatestBundle = async () => {
        const local = readVaultBundle(uid) ?? bundle!;
        const dto = await createAuthenticatedCoreClient(token).getVaultUnlockBootstrap(
          getOrCreateDeviceFingerprint(),
        );
        const mapped = mapVaultUnlockBootstrapToStored(dto);
        const merged = mergeDeviceShareFromServer({
          localShareB64: local.device_share_b64,
          serverShareB64: dto.device_share,
        });
        return {
          ...mapped,
          device_share_b64: merged?.deviceShareB64 || local.device_share_b64,
        };
      };
      try {
        const afterMlDsa = await ensureMlDsaIdentityOnUnlock({
          userId: uid,
          vaultKey,
          bundle,
          upload: async (body) => {
            await createAuthenticatedCoreClient(token).uploadMlDsaIdentityKey(body);
          },
          readLatestBundle,
        });
        if (afterMlDsa.encrypted_private_key.payload !== bundle.encrypted_private_key.payload) {
          writeVaultBundle(afterMlDsa, uid);
          bundle = afterMlDsa;
        }
      } catch {
        /* Unlock already succeeded; a later unlock can retry the identity upgrade. */
      }
      try {
        const current = readVaultBundle(uid) ?? bundle;
        const afterX25519 = await ensureX25519IdentityOnUnlock({
          userId: uid,
          vaultKey,
          bundle: current,
          upload: async (body) => {
            await createAuthenticatedCoreClient(token).uploadX25519IdentityKey(body);
          },
          readLatestBundle,
        });
        if (afterX25519.encrypted_private_key.payload !== current.encrypted_private_key.payload) {
          writeVaultBundle(afterX25519, uid);
        }
      } catch {
        /* Unlock already succeeded; a later unlock can retry the identity upgrade. */
      }
    },
    [userId, accessToken],
  );

  const tryUnlockWithMasterPassword = useCallback(async (masterPassword: string): Promise<MasterPasswordUnlockResult> => {
    // Prefer refs so callers that applyAccessTokenResponse then unlock in the same turn
    // see the new session immediately (userId / accessToken state may lag one paint).
    const unlockUserId = userIdRef.current;
    const unlockAccessToken = accessTokenRef.current;
    const bundle = readVaultBundle(unlockUserId);
    if (!bundle || !unlockUserId) {
      return { ok: false, reason: "no_bundle" };
    }
    const acquired = await resolveUnlockServerShare({
      userId: unlockUserId,
      accessToken: unlockAccessToken,
      bundle,
    });
    if (!acquired) {
      return { ok: false, reason: "server_share_unavailable" };
    }
    const material = readVaultBundle(unlockUserId) ?? bundle;
    const pwd = new TextEncoder().encode(masterPassword);
    let serverA: Uint8Array | null = null;
    let deviceB: Uint8Array | null = null;
    let salt: Uint8Array | null = null;
    try {
      serverA = base64ToBytes(acquired.shareB64);
      try {
        deviceB = await openBundleDeviceShare(unlockUserId, material.device_share_b64);
      } catch {
        // Hybrid envelope that this browser cannot open (missing/mismatched
        // wrap keys) is not a wrong master password.
        return { ok: false, reason: "device_share_unavailable" };
      }
      salt = base64ToBytes(material.password_kdf_salt_b64);
      const shareC = await derivePasswordShareC({
        masterPasswordUtf8: pwd,
        passwordKdfSalt: salt,
        passwordKdfParamsVersion: material.password_kdf_params_version,
      });
      const vaultKey = await reconstructVaultKeyWithMasterPassword({
        masterPasswordUtf8: pwd,
        serverKeyShare: serverA,
        deviceShare: deviceB,
        passwordKdfSalt: salt,
        passwordKdfParamsVersion: material.password_kdf_params_version,
      });
      await decryptUserIdentityFromEncryptedBlob(vaultKey, material.encrypted_private_key.payload);
      if (vaultKeyRef.current) {
        wipeBytes(vaultKeyRef.current);
      }
      if (passwordShareCRef.current) {
        wipeBytes(passwordShareCRef.current);
      }
      vaultKeyRef.current = vaultKey;
      passwordShareCRef.current = shareC;
      setVaultKey(vaultKey);
      setPasswordShareC(shareC);
      vaultUnlockedRef.current = true;
      setVaultUnlocked(true);
      lastActivityRef.current = Date.now();
      clearVaultUnlockSession();
      setSuggestLongerMasterPassword(
        shouldSuggestLongerMasterPassword({
          passwordLength: masterPassword.length,
          dismissed: readShortMasterPasswordHintDismissed(localStorage, unlockUserId),
        }),
      );
      await upgradeIdentityKeys(vaultKey);
      const token = unlockAccessToken;
      if (token) {
        const enrollPassword = pwd.slice();
        void enrollLoginVerifierIfMissing({
          accessToken: token,
          userId: unlockUserId,
          masterPasswordUtf8: enrollPassword,
        })
          .catch(() => {
            /* best-effort: a missing verifier still allows the emailed-code path */
          })
          .finally(() => {
            wipeBytes(enrollPassword);
          });
        void buildVaultUnlockAttestation({
          userId: unlockUserId,
          vaultKey,
          encryptedPrivateKeyPayloadB64: material.encrypted_private_key.payload,
        })
          .then((attestation) =>
            createAuthenticatedCoreClient(token).recordVaultUnlock(attestation),
          )
          .catch(() => {
            /* best-effort: unlock UI must not fail if telemetry POST fails */
          });
      }
      return { ok: true };
    } catch (error) {
      if (error instanceof UnsupportedIdentityBundleError || isClientUpgradeRequiredError(error)) {
        setClientUpgradeRequired(true);
        return { ok: false, reason: "upgrade_required" };
      }
      return { ok: false, reason: "rejected" };
    } finally {
      wipeBytes(pwd);
      if (serverA) wipeBytes(serverA);
      if (deviceB) wipeBytes(deviceB);
      if (salt) wipeBytes(salt);
    }
  }, [upgradeIdentityKeys]);

  useEffect(() => {
    if (!postLoginVaultUnlockPending) {
      return;
    }
    const decision = decidePostLoginAutoUnlock({
      hasPendingPassword: hasPendingLoginMasterPassword(),
      unlockAttemptInFlight: postLoginUnlockAttemptRef.current > 0,
      accessToken,
      userId,
      deviceTrustStatus,
      vaultUnlocked,
      vaultUnlockBootstrapLoading,
    });
    if (decision === "wait" || decision === "noop") {
      return;
    }
    if (decision === "wipe") {
      // Manual approval / blocked / error / already unlocked: never keep the password.
      clearLoginMasterPasswordForAutoUnlock();
      return;
    }

    const password = takePendingLoginMasterPassword();
    if (!password) {
      setPostLoginVaultUnlockPending(false);
      return;
    }

    const attemptId = postLoginUnlockAttemptRef.current + 1;
    postLoginUnlockAttemptRef.current = attemptId;
    setPostLoginVaultUnlockPending(true);

    // Once the password is taken, always finish the attempt and clear the pending
    // flag — do not abort on effect re-runs (would drop the only copy of the secret).
    void (async () => {
      try {
        if (!userId || !readVaultBundle(userId)) {
          return;
        }
        await tryUnlockWithMasterPassword(password);
      } finally {
        if (postLoginUnlockAttemptRef.current === attemptId) {
          postLoginUnlockAttemptRef.current = 0;
          setPostLoginVaultUnlockPending(false);
        }
      }
    })();
  }, [
    accessToken,
    userId,
    deviceTrustStatus,
    vaultUnlockBootstrapLoading,
    vaultUnlocked,
    postLoginVaultUnlockPending,
    clearLoginMasterPasswordForAutoUnlock,
    tryUnlockWithMasterPassword,
  ]);

  const applyUnlockedSecrets = useCallback(
    (nextVaultKey: Uint8Array, nextShareC: Uint8Array) => {
      if (vaultKeyRef.current) {
        wipeBytes(vaultKeyRef.current);
      }
      if (passwordShareCRef.current) {
        wipeBytes(passwordShareCRef.current);
      }
      vaultKeyRef.current = nextVaultKey;
      passwordShareCRef.current = nextShareC;
      setVaultKey(nextVaultKey);
      setPasswordShareC(nextShareC);
      vaultUnlockedRef.current = true;
      setVaultUnlocked(true);
      lastActivityRef.current = Date.now();
      clearVaultUnlockSession();
      void upgradeIdentityKeys(nextVaultKey);
      const token = accessToken;
      const bundle = userId ? readVaultBundle(userId) : null;
      if (token && userId && bundle?.encrypted_private_key?.payload) {
        void buildVaultUnlockAttestation({
          userId,
          vaultKey: nextVaultKey,
          encryptedPrivateKeyPayloadB64: bundle.encrypted_private_key.payload,
        })
          .then((attestation) =>
            createAuthenticatedCoreClient(token).recordVaultUnlock(attestation),
          )
          .catch(() => {
            /* best-effort */
          });
      }
    },
    [userId, accessToken, upgradeIdentityKeys],
  );

  const verifyMasterPassword = useCallback(
    async (masterPassword: string): Promise<boolean | "upgrade_required"> => {
      const bundle = readVaultBundle(userId);
      if (!bundle) {
        return false;
      }
      const pwd = new TextEncoder().encode(masterPassword);
      let salt: Uint8Array | null = null;
      let derived: Uint8Array | null = null;
      try {
        salt = base64ToBytes(bundle.password_kdf_salt_b64);
        derived = await derivePasswordShareC({
          masterPasswordUtf8: pwd,
          passwordKdfSalt: salt,
          passwordKdfParamsVersion: bundle.password_kdf_params_version,
        });
        // Unlocked session already holds C in memory. Comparing it avoids another fetch of A.
        if (passwordShareCRef.current && bytesEqual(derived, passwordShareCRef.current)) {
          if (vaultKeyRef.current) {
            await decryptUserIdentityFromEncryptedBlob(
              vaultKeyRef.current,
              bundle.encrypted_private_key.payload,
            );
          }
          return true;
        }
        if (!userId) {
          return false;
        }
        const acquired = await resolveUnlockServerShare({
          userId,
          accessToken,
          bundle,
        });
        if (!acquired) {
          return false;
        }
        const material = readVaultBundle(userId) ?? bundle;
        const serverA = base64ToBytes(acquired.shareB64);
        let deviceB: Uint8Array | null = null;
        const materialSalt = base64ToBytes(material.password_kdf_salt_b64);
        try {
          deviceB = await openBundleDeviceShare(userId, material.device_share_b64);
          const vaultKey = await reconstructVaultKeyWithMasterPassword({
            masterPasswordUtf8: pwd,
            serverKeyShare: serverA,
            deviceShare: deviceB,
            passwordKdfSalt: materialSalt,
            passwordKdfParamsVersion: material.password_kdf_params_version,
          });
          await decryptUserIdentityFromEncryptedBlob(vaultKey, material.encrypted_private_key.payload);
          wipeBytes(vaultKey);
          return true;
        } finally {
          wipeBytes(serverA);
          if (deviceB) {
            wipeBytes(deviceB);
          }
          wipeBytes(materialSalt);
        }
      } catch (error) {
        if (error instanceof UnsupportedIdentityBundleError || isClientUpgradeRequiredError(error)) {
          setClientUpgradeRequired(true);
          return "upgrade_required";
        }
        return false;
      } finally {
        wipeBytes(pwd);
        if (salt) wipeBytes(salt);
        if (derived) wipeBytes(derived);
      }
    },
    [userId, accessToken],
  );

  const changeMasterPassword = useCallback(
    async (input: {
      oldPassword: string;
      newPassword: string;
      workspaceIds: string[];
    }): Promise<{ ok: true; masterPasswordChangedAt: string } | { ok: false; error: string }> => {
      if (!accessToken || !userId || !vaultKeyRef.current || !passwordShareCRef.current) {
        return { ok: false, error: "not_unlocked" };
      }
      if (!masterPasswordMeetsNewPasswordPolicy(input.newPassword)) {
        return { ok: false, error: "too_short" };
      }
      const bundle = readVaultBundle(userId);
      if (!bundle) {
        return { ok: false, error: "no_bundle" };
      }

      const oldPwd = new TextEncoder().encode(input.oldPassword);
      const newPwd = new TextEncoder().encode(input.newPassword);
      let oldShareC: Uint8Array | null = null;
      let deviceB: Uint8Array | null = null;
      let rebalanced: Awaited<ReturnType<typeof rebalanceServerShareForNewPassword>> | null = null;

      try {
        deviceB = await openBundleDeviceShare(userId, bundle.device_share_b64);
        const salt = base64ToBytes(bundle.password_kdf_salt_b64);
        try {
          oldShareC = await derivePasswordShareC({
            masterPasswordUtf8: oldPwd,
            passwordKdfSalt: salt,
            passwordKdfParamsVersion: bundle.password_kdf_params_version,
          });
          if (!passwordShareCRef.current || !bytesEqual(oldShareC, passwordShareCRef.current)) {
            return { ok: false, error: "wrong_old_password" };
          }
          if (vaultKeyRef.current) {
            await decryptUserIdentityFromEncryptedBlob(
              vaultKeyRef.current,
              bundle.encrypted_private_key.payload,
            );
          }
        } catch (error) {
          if (error instanceof UnsupportedIdentityBundleError) {
            setClientUpgradeRequired(true);
            return { ok: false, error: "upgrade_required" };
          }
          return { ok: false, error: "wrong_old_password" };
        } finally {
          wipeBytes(salt);
        }

        rebalanced = await rebalanceServerShareForNewPassword({
          newMasterPasswordUtf8: newPwd,
          vaultKey: vaultKeyRef.current,
          deviceShare: deviceB,
          passwordKdfParamsVersion: bundle.password_kdf_params_version,
        });
        wipeBytes(deviceB);
        deviceB = null;

        const client = createAuthenticatedCoreClient(accessToken);
        if (input.workspaceIds.length > 0 && oldShareC) {
          await migratePersonalFoldersAfterPasswordChange({
            core: client,
            workspaceIds: input.workspaceIds,
            oldPasswordShareC: oldShareC,
            newPasswordShareC: rebalanced.passwordShareC,
          });
        }

        const nextServerShareB64 = bytesToBase64(rebalanced.serverKeyShare);
        const email = readLocalProfile(userId)?.email ?? "";
        const loginKey = await loginKeyBase64(email, newPwd);
        const response = await client.changeMasterPassword({
          server_key_share: nextServerShareB64,
          password_kdf_salt: bytesToBase64(rebalanced.passwordKdfSalt),
          password_kdf_params_version: rebalanced.passwordKdfParamsVersion,
          master_password_policy_version: MASTER_PASSWORD_POLICY_VERSION,
          ...(loginKey ? { login_key: loginKey } : {}),
        });

        // Commit A in memory before rewriting disk so an in-flight bootstrap fetch
        // cannot put the previous share back, and disk never receives the new share.
        rememberServerKeyShare(userId, nextServerShareB64);
        writeVaultBundle(
          {
            ...bundle,
            password_kdf_salt_b64: bytesToBase64(rebalanced.passwordKdfSalt),
            password_kdf_params_version: rebalanced.passwordKdfParamsVersion,
          },
          userId,
        );

        if (passwordShareCRef.current) {
          wipeBytes(passwordShareCRef.current);
        }
        passwordShareCRef.current = rebalanced.passwordShareC;
        setPasswordShareC(rebalanced.passwordShareC);
        clearVaultUnlockSession();
        setMasterPasswordChangedAt(response.master_password_changed_at);
        setSuggestLongerMasterPassword(false);
        clearDeviceUnlockSecrets(userId);
        window.dispatchEvent(new CustomEvent("okkey:master-password-changed"));

        wipeBytes(rebalanced.serverKeyShare);
        wipeBytes(rebalanced.passwordKdfSalt);
        rebalanced = null;

        return { ok: true, masterPasswordChangedAt: response.master_password_changed_at };
      } catch (error: unknown) {
        if (error instanceof ApiRequestError && error.body.error === "MASTER_PASSWORD_POLICY_REJECTED") {
          return { ok: false, error: "policy_rejected" };
        }
        return { ok: false, error: "change_failed" };
      } finally {
        wipeBytes(oldPwd);
        wipeBytes(newPwd);
        if (oldShareC) {
          wipeBytes(oldShareC);
        }
        if (deviceB) {
          wipeBytes(deviceB);
        }
        if (rebalanced) {
          wipeBytes(rebalanced.passwordShareC);
          wipeBytes(rebalanced.serverKeyShare);
          wipeBytes(rebalanced.passwordKdfSalt);
        }
      }
    },
    [accessToken, userId],
  );

  const setVaultIdleLockMs = useCallback((ms: number) => {
    setVaultIdleLockMsState(ms);
  }, []);

  const applyApprovalSnapshot = useCallback(
    (body: DeviceApprovalStatusResponseDto) => {
      const snapshot = trustFromApprovalStatus(body);
      if (snapshot.status === "trusted") {
        clearDeviceApprovalStatus();
        setDeviceApprovalWatch(false);
        foreverBlockedRef.current = false;
      }
      if (snapshot.status === "blocked" && snapshot.blockedUntil == null) {
        foreverBlockedRef.current = true;
      } else if (snapshot.status !== "trusted") {
        foreverBlockedRef.current = false;
      }
      setDeviceTrustStatus(snapshot.status);
      setDeviceBlockedUntil(snapshot.status === "blocked" ? snapshot.blockedUntil : null);
      setCurrentDeviceId(snapshot.deviceId);
      currentDeviceIdRef.current = snapshot.deviceId;
      pendingDeviceIdRef.current = snapshot.status === "trusted" ? null : snapshot.deviceId;
      if (snapshot.status === "blocked") {
        clearBoundDeviceSession();
        void clearDeviceSigningKey();
        if (vaultUnlockedRef.current) {
          lockVault();
        }
      }
    },
    [lockVault],
  );

  const followApprovalStatus = useCallback(async (): Promise<boolean> => {
    const credential = readDeviceApprovalStatus();
    if (!credential) {
      setDeviceApprovalWatch(false);
      return false;
    }
    setDeviceApprovalWatch(true);
    try {
      applyApprovalSnapshot(await fetchDeviceApprovalStatus(credential));
      return readDeviceApprovalStatus() !== null;
    } catch (error: unknown) {
      if (error instanceof ApiRequestError && error.status === 401) {
        // Retry/register may have rotated the token while this request was in flight.
        // Only drop storage when the failed token is still the current one.
        if (clearDeviceApprovalStatusIfCurrent(credential.token)) {
          setDeviceApprovalWatch(false);
          return false;
        }
        return readDeviceApprovalStatus() !== null;
      }
      return true;
    }
  }, [applyApprovalSnapshot]);
  followApprovalStatusRef.current = followApprovalStatus;

  const refreshDeviceTrust = useCallback(async () => {
    if (!accessToken || !userId) {
      if (readDeviceApprovalStatus()) {
        const kept = await followApprovalStatus();
        if (!kept) {
          logout();
        }
      }
      return;
    }
    try {
      const client = createAuthenticatedCoreClient(accessToken);
      const fingerprint = getOrCreateDeviceFingerprint();
      const knownDeviceId = pendingDeviceIdRef.current ?? currentDeviceIdRef.current;
      const snapshot = await pollDeviceTrust(client, fingerprint, knownDeviceId, userId);

      const credential = readDeviceApprovalStatus();
      if (credential) {
        try {
          const approvalBody = await fetchDeviceApprovalStatus(credential);
          const approval = trustFromApprovalStatus(approvalBody);
          const bearerStale =
            (approval.status === "blocked" && snapshot.status !== "blocked") ||
            (approval.status === "trusted" && snapshot.status !== "trusted") ||
            (approval.status === "pending" &&
              (snapshot.status === "rejected" || snapshot.status === "error"));
          if (bearerStale) {
            // Session-scoped GET /devices can lag or miss the row after reject→retry
            // while the approval credential still tracks the same pending device.
            applyApprovalSnapshot(approvalBody);
            return;
          }
        } catch (error: unknown) {
          if (error instanceof ApiRequestError && error.status === 401) {
            clearDeviceApprovalStatusIfCurrent(credential.token);
          }
        }
      }

      // Sticky forever-block is optimistic only; clear when server is no longer blocked
      // (Settings unblock / re-trust must leave /account/device-pending without reload).
      if (snapshot.status === "blocked" && snapshot.blockedUntil == null) {
        foreverBlockedRef.current = true;
      } else {
        foreverBlockedRef.current = false;
      }
      pendingDeviceIdRef.current =
        snapshot.status === "pending" ||
        snapshot.status === "rejected" ||
        snapshot.status === "blocked"
          ? snapshot.deviceId
          : null;
      setDeviceTrustStatus(snapshot.status);
      setDeviceBlockedUntil(
        snapshot.status === "blocked" ? (snapshot.blockedUntil ?? null) : null,
      );
      setCurrentDeviceId(snapshot.deviceId);
      currentDeviceIdRef.current = snapshot.deviceId;
      setDeviceNeedsRecovery(snapshot.needsRecovery === true);
      setDeviceShareReapproval(snapshot.needsShareReapproval === true);
      // Poll returns a fresh array every 2s; keep previous reference when equal so
      // AuthVault context consumers (item forms / datepicker) do not re-render on a tick.
      setDeviceApprovers((prev) =>
        deviceApproversEqual(prev, snapshot.approverDevices) ? prev : snapshot.approverDevices,
      );
      // Revoke/block from another browser must drop local unlock immediately.
      if (snapshot.status !== "trusted" && vaultUnlockedRef.current) {
        lockVault();
      }
      // Keep the signing key after a soft rejection so "Try again" can rebind
      // without a full sign-out. Blocked devices still wipe the key.
      if (snapshot.status === "blocked") {
        clearBoundDeviceSession();
        void clearDeviceSigningKey();
      }
    } catch (error: unknown) {
      if (error instanceof ApiRequestError && error.status === 401) {
        if (readDeviceApprovalStatus()) {
          clearBoundDeviceSession();
          clearStoredSession();
          setAccessToken(null);
          setDeviceApprovalWatch(true);
          const kept = await followApprovalStatus();
          if (!kept) {
            logout();
          }
          return;
        }
        clearBoundDeviceSession();
        logout();
        return;
      }
      // Best-effort; keep last known trust status on transient network errors.
    }
  }, [accessToken, applyApprovalSnapshot, followApprovalStatus, lockVault, logout, userId]);

  const markDeviceBlockedForever = useCallback(() => {
    foreverBlockedRef.current = true;
    setDeviceTrustStatus("blocked");
    setDeviceBlockedUntil(null);
    if (vaultUnlockedRef.current) {
      lockVault();
    }
  }, [lockVault]);

  // Keep trust live so revoke/block on another device ends access without a full reload.
  useEffect(() => {
    if (!accessToken || !userId) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshDeviceTrust();
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [accessToken, refreshDeviceTrust, userId]);

  useEffect(() => {
    if (accessToken || !deviceApprovalWatch) {
      return;
    }
    let cancelled = false;
    const tick = () => {
      if (cancelled) {
        return;
      }
      void followApprovalStatus().then((kept) => {
        if (!cancelled && !kept) {
          logout();
        }
      });
    };
    tick();
    const timer = window.setInterval(tick, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [accessToken, deviceApprovalWatch, followApprovalStatus, logout]);

  const retryDeviceRegistration = useCallback(async () => {
    // Always reopen the rejected row via the approval credential when present,
    // even if a Bearer survived the rejection. Register-only would mint a second
    // pending fingerprint the old session cannot see as blocked.
    const approvalCredential = readDeviceApprovalStatus();
    if (approvalCredential) {
      setDeviceTrustStatus("checking");
      setDeviceBlockedUntil(null);
      try {
        const next = await retryDeviceApprovalRequest(approvalCredential);
        rememberDeviceApprovalStatus({
          token: next.approval_status_token,
          deviceId: next.device_id,
          expiresAt: next.approval_status_expires_at,
        });
        setDeviceApprovalWatch(true);
        setDeviceTrustStatus("pending");
        setCurrentDeviceId(next.device_id);
        currentDeviceIdRef.current = next.device_id;
        pendingDeviceIdRef.current = next.device_id;
        setDeviceNeedsRecovery(false);
        setDeviceShareReapproval(false);
        if (accessToken && userId) {
          const client = createAuthenticatedCoreClient(accessToken);
          const fingerprint = getOrCreateDeviceFingerprint();
          // Same fingerprint as the reopened row: refresh wrap keys / OT pubs.
          // 409 means the fingerprint is already trusted under another key —
          // resolveDeviceTrust binds via wrap proof using details.device_id.
          try {
            await registerCurrentBrowserDevice(client, fingerprint, { userId });
          } catch (error: unknown) {
            if (
              !(
                error instanceof ApiRequestError &&
                error.body.error === "DEVICE_FINGERPRINT_ALREADY_TRUSTED"
              )
            ) {
              throw error;
            }
          }
          const snapshot = await resolveDeviceTrust(client, userId);
          if (snapshot.status === "blocked" && snapshot.blockedUntil == null) {
            foreverBlockedRef.current = true;
          } else {
            foreverBlockedRef.current = false;
          }
          pendingDeviceIdRef.current =
            snapshot.status === "pending" ||
            snapshot.status === "rejected" ||
            snapshot.status === "blocked"
              ? snapshot.deviceId
              : snapshot.status === "trusted"
                ? null
                : pendingDeviceIdRef.current;
          setDeviceTrustStatus(snapshot.status);
          setDeviceBlockedUntil(
            snapshot.status === "blocked" ? (snapshot.blockedUntil ?? null) : null,
          );
          setCurrentDeviceId(snapshot.deviceId);
          currentDeviceIdRef.current = snapshot.deviceId;
          setDeviceApprovers(snapshot.approverDevices);
          setDeviceNeedsRecovery(snapshot.needsRecovery === true);
          setDeviceShareReapproval(snapshot.needsShareReapproval === true);
          if (snapshot.status === "blocked") {
            clearBoundDeviceSession();
            void clearDeviceSigningKey();
          }
        } else {
          setDeviceApprovers([]);
        }
      } catch (error: unknown) {
        if (error instanceof ApiRequestError && error.status === 401) {
          clearDeviceApprovalStatus();
          setDeviceApprovalWatch(false);
          logout();
          return;
        }
        if (error instanceof ApiRequestError && error.body.error === "DEVICE_BLOCKED") {
          setDeviceTrustStatus("blocked");
          return;
        }
        setDeviceTrustStatus("error");
      }
      return;
    }
    if (!accessToken || !userId) {
      return;
    }
    foreverBlockedRef.current = false;
    setDeviceTrustStatus("checking");
    setDeviceBlockedUntil(null);
    const client = createAuthenticatedCoreClient(accessToken);
    try {
      const fingerprint = getOrCreateDeviceFingerprint();
      // 409: fingerprint already trusted — resolveDeviceTrust binds via wrap proof.
      try {
        await registerCurrentBrowserDevice(client, fingerprint, { userId });
      } catch (error: unknown) {
        if (
          !(
            error instanceof ApiRequestError &&
            error.body.error === "DEVICE_FINGERPRINT_ALREADY_TRUSTED"
          )
        ) {
          throw error;
        }
      }
      const snapshot = await resolveDeviceTrust(client, userId);
      if (snapshot.status === "blocked" && snapshot.blockedUntil == null) {
        foreverBlockedRef.current = true;
      } else {
        foreverBlockedRef.current = false;
      }
      pendingDeviceIdRef.current =
        snapshot.status === "pending" ||
        snapshot.status === "rejected" ||
        snapshot.status === "blocked"
          ? snapshot.deviceId
          : snapshot.status === "trusted"
            ? null
            : pendingDeviceIdRef.current;
      setDeviceTrustStatus(snapshot.status);
      setDeviceBlockedUntil(
        snapshot.status === "blocked" ? (snapshot.blockedUntil ?? null) : null,
      );
      setCurrentDeviceId(snapshot.deviceId);
      currentDeviceIdRef.current = snapshot.deviceId;
      setDeviceApprovers(snapshot.approverDevices);
      setDeviceNeedsRecovery(snapshot.needsRecovery === true);
      setDeviceShareReapproval(snapshot.needsShareReapproval === true);
      if (snapshot.status === "blocked") {
        clearBoundDeviceSession();
        void clearDeviceSigningKey();
      }
    } catch (error: unknown) {
      if (error instanceof ApiRequestError && error.status === 401) {
        if (readDeviceApprovalStatus()) {
          clearBoundDeviceSession();
          clearStoredSession();
          setAccessToken(null);
          setDeviceApprovalWatch(true);
          const kept = await followApprovalStatus();
          if (!kept) {
            logout();
          }
          return;
        }
        clearBoundDeviceSession();
        logout();
        return;
      }
      setDeviceTrustStatus("error");
    }
  }, [accessToken, followApprovalStatus, logout, userId]);

  const dismissLongerMasterPasswordHint = useCallback(() => {
    const id = userIdRef.current;
    if (id) {
      writeShortMasterPasswordHintDismissed(localStorage, id);
    }
    setSuggestLongerMasterPassword(false);
  }, []);

  const hasVaultBundle = readVaultBundle(userId) !== null;

  const value = useMemo<AuthVaultContextValue>(
    () => ({
      accessToken,
      userId,
      vaultUnlocked,
      passwordShareC,
      vaultKey,
      pendingEmail,
      emailChallengeId,
      emailResendAvailableAt,
      emailDeliverable,
      registrationAuthStateId,
      twoFactorAuthStateId,
      authClient,
      profile,
      setEmailChallenge,
      clearEmailLoginFlow,
      setRegistrationAuthStateId,
      setTwoFactorAuthStateId: setTwoFactorAuthStateIdState,
      applyAccessTokenResponse,
      logout,
      lockVault,
      touchActivity,
      saveVaultBundle,
      updateLocalProfile,
      tryUnlockWithMasterPassword,
      retainLoginMasterPasswordForAutoUnlock,
      clearLoginMasterPasswordForAutoUnlock,
      postLoginVaultUnlockPending,
      clientUpgradeRequired,
      ensureVaultBundleForUnlock,
      applyUnlockedSecrets,
      verifyMasterPassword,
      changeMasterPassword,
      suggestLongerMasterPassword,
      dismissLongerMasterPasswordHint,
      setVaultIdleLockMs,
      masterPasswordChangedAt,
      hasVaultBundle,
      vaultUnlockBootstrapLoading,
      vaultIdleLockMs,
      deviceTrustStatus,
      deviceBlockedUntil,
      currentDeviceId,
      deviceApprovers,
      deviceNeedsRecovery,
      deviceShareReapproval,
      refreshDeviceTrust,
      markDeviceBlockedForever,
      retryDeviceRegistration,
      deviceApprovalWatch,
    }),
    [
      accessToken,
      userId,
      vaultUnlocked,
      passwordShareC,
      vaultKey,
      pendingEmail,
      emailChallengeId,
      emailResendAvailableAt,
      emailDeliverable,
      registrationAuthStateId,
      twoFactorAuthStateId,
      authClient,
      profile,
      setEmailChallenge,
      clearEmailLoginFlow,
      applyAccessTokenResponse,
      logout,
      lockVault,
      touchActivity,
      saveVaultBundle,
      updateLocalProfile,
      tryUnlockWithMasterPassword,
      retainLoginMasterPasswordForAutoUnlock,
      clearLoginMasterPasswordForAutoUnlock,
      postLoginVaultUnlockPending,
      clientUpgradeRequired,
      ensureVaultBundleForUnlock,
      applyUnlockedSecrets,
      verifyMasterPassword,
      changeMasterPassword,
      suggestLongerMasterPassword,
      dismissLongerMasterPasswordHint,
      setVaultIdleLockMs,
      masterPasswordChangedAt,
      hasVaultBundle,
      vaultUnlockBootstrapLoading,
      vaultIdleLockMs,
      deviceTrustStatus,
      deviceBlockedUntil,
      currentDeviceId,
      deviceApprovers,
      deviceNeedsRecovery,
      deviceShareReapproval,
      refreshDeviceTrust,
      markDeviceBlockedForever,
      retryDeviceRegistration,
      deviceApprovalWatch,
    ],
  );

  return (
    <AuthVaultContext.Provider value={value}>
      {children}
      <VaultIdleLockBridge
        accessToken={accessToken}
        userId={userId}
        vaultUnlocked={vaultUnlocked}
        vaultIdleLockMs={vaultIdleLockMs}
        lockVault={lockVault}
        touchActivity={touchActivity}
        lastActivityRef={lastActivityRef}
      />
    </AuthVaultContext.Provider>
  );
}

export function useAuthVault(): AuthVaultContextValue {
  const ctx = useContext(AuthVaultContext);
  if (ctx == null) {
    throw new Error("useAuthVault must be used within AuthVaultProvider");
  }
  return ctx;
}

export function useAuthenticatedCoreClient() {
  const { accessToken } = useAuthVault();
  return useMemo(() => {
    if (!accessToken) {
      return null;
    }
    return createAuthenticatedCoreClient(accessToken);
  }, [accessToken]);
}
