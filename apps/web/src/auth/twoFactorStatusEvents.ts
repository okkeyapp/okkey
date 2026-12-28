/** Window event dispatched after 2FA is enabled or disabled so other UI can update without a reload. */
export const TWO_FACTOR_STATUS_EVENT = "okkey:two-factor-status";

export type TwoFactorStatusEventDetail = { enabled: boolean };

export function dispatchTwoFactorStatusChanged(enabled: boolean): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<TwoFactorStatusEventDetail>(TWO_FACTOR_STATUS_EVENT, { detail: { enabled } }),
  );
}
