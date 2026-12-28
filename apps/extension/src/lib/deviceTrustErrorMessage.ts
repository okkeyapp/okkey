const RAW_CODE_PATTERN = /^[A-Z][A-Z0-9_]+$/;

const RECOVERY_CODES = new Set([
  "DEVICE_FINGERPRINT_ALREADY_TRUSTED",
  "DEVICE_REBIND_REQUIRES_RECOVERY",
]);

export type DeviceTrustTranslate = (key: string) => string;

/** True when the message is a machine code that must never be shown to the user. */
export function isRawDeviceErrorCode(message: string | null | undefined): boolean {
  return RAW_CODE_PATTERN.test(message?.trim() ?? "");
}

/**
 * Localized text for a device trust failure. Raw server / internal codes are
 * mapped to user-facing messages; unknown codes fall back to a generic message.
 */
export function deviceTrustErrorMessage(
  message: string | null | undefined,
  t: DeviceTrustTranslate,
): string {
  const value = message?.trim() ?? "";
  if (RECOVERY_CODES.has(value)) {
    return t("web.devicePending.recoveryRequiredBody");
  }
  if (value === "" || isRawDeviceErrorCode(value)) {
    return t("web.devicePending.errorBody");
  }
  return value;
}

/** Web route that hosts the recovery-key restore flow (ACCOUNT_RESTORE_PATH in apps/web). */
export const ACCOUNT_RESTORE_PATH = "/account/restore";

export function accountRestorePageUrl(webBaseUrl: string): string {
  return new URL(ACCOUNT_RESTORE_PATH, webBaseUrl.replace(/\/$/, "") + "/").toString();
}
