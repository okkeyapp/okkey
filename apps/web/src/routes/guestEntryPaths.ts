import {
  ACCOUNT_DEVICE_PENDING_PATH,
  ACCOUNT_PASSKEY_APPROVAL_PATH,
  ACCOUNT_LOCK_PATH,
  ACCOUNT_NEW_PATH,
  ACCOUNT_RESTORE_PATH,
  AUTH_EMAIL_PATH,
  AUTH_EXTENSION_START_PATH,
  AUTH_MASTER_PASSWORD_PATH,
  AUTH_OTP_PATH,
  AUTH_REGISTRATION_LEGACY_PATH,
  AUTH_TWO_FACTOR_PATH,
  AUTH_WEBAUTHN_PATH,
  isCapsulePublicPathname,
  isDevUiPathname,
  isInvitePathname,
  isPrivacyPolicyPathname,
  SETUP_PATH,
  UNLOCK_PASSWORD_LEGACY_PATH,
} from "./paths";
import { isDevUiGalleryEnabledForCurrentHost } from "./devUiAccess";

export type GuestEntryPathContext = {
  inOtpFlow: boolean;
  hasRegistrationAuthState: boolean;
  hasTwoFactorAuthState: boolean;
};

/**
 * Routes that may render **without** a Bearer session (see AuthSessionGate).
 * Must stay in sync with `GuestAuthOnly` / public account routes in AppRoutes.
 */
export function isAllowedPathWithoutBearerSession(pathname: string, ctx: GuestEntryPathContext): boolean {
  if (isDevUiPathname(pathname) && isDevUiGalleryEnabledForCurrentHost()) {
    return true;
  }
  if (isCapsulePublicPathname(pathname)) {
    return true;
  }
  if (pathname === AUTH_EMAIL_PATH) {
    return true;
  }
  if (pathname === SETUP_PATH) {
    return true;
  }
  if (pathname === AUTH_EXTENSION_START_PATH) {
    return true;
  }
  if (pathname === AUTH_WEBAUTHN_PATH) {
    return true;
  }
  if (pathname === AUTH_OTP_PATH && ctx.inOtpFlow) {
    return true;
  }
  if (pathname === AUTH_MASTER_PASSWORD_PATH && ctx.inOtpFlow) {
    return true;
  }
  if ((pathname === ACCOUNT_NEW_PATH || pathname === AUTH_REGISTRATION_LEGACY_PATH) && ctx.hasRegistrationAuthState) {
    return true;
  }
  if (pathname === AUTH_TWO_FACTOR_PATH && ctx.hasTwoFactorAuthState) {
    return true;
  }
  if (pathname === ACCOUNT_LOCK_PATH || pathname === UNLOCK_PASSWORD_LEGACY_PATH) {
    return true;
  }
  if (pathname === ACCOUNT_DEVICE_PENDING_PATH || pathname === ACCOUNT_PASSKEY_APPROVAL_PATH) {
    return true;
  }
  if (pathname === ACCOUNT_RESTORE_PATH) {
    return true;
  }
  if (isInvitePathname(pathname)) {
    return true;
  }
  if (isPrivacyPolicyPathname(pathname)) {
    return true;
  }
  return false;
}
