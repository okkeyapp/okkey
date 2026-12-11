import type { WebMessageValues } from "@okkey/i18n";
import type { ComponentType } from "react";

/**
 * Props for the optional “Sign in with SSO” entry on the email sign-in screen.
 * Open core leaves {@link ExternalSignInModule.SignInWithSsoSlot} null.
 */
export type SignInWithSsoSlotProps = {
  t: (messageKey: string, values?: WebMessageValues) => string;
  /**
   * Plan grants `sso` for this instance (self-host modules → ENTERPRISE matrix;
   * SaaS → billing plan). When false the host must not mount this slot.
   */
  planHasSso: boolean;
};

/**
 * Optional external sign-in (SSO) web module.
 * A non-null {@link SignInWithSsoSlot} is shown on `/auth/email` only when the
 * plan also grants `sso`. Without a plugin (open-core stub) nothing is shown
 * and email-code sign-in is unchanged.
 */
export type ExternalSignInModule = {
  SignInWithSsoSlot: ComponentType<SignInWithSsoSlotProps> | null;
};

/**
 * Whether the SSO entry should render on the sign-in screen.
 * Requires both a registered plugin slot and the `sso` plan feature.
 */
export function isSignInSsoSlotVisible(input: {
  slotRegistered: boolean;
  planHasSso: boolean;
}): boolean {
  return input.slotRegistered && input.planHasSso;
}
