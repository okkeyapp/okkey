import type { AuthError, AuthService } from "../auth/service.ts";

/**
 * Verified external identity from an IdP assertion (OIDC / LDAP / SAML plugin).
 *
 * Binding key is always `(issuer, subject)`. Email is a display attribute only
 * and MUST NOT be used as the primary key for linking accounts.
 *
 * Binding storage (issuer+subject → Core userId) is a plugin concern: plugins
 * keep their own tables. Core never binds by email and never issues a session
 * from this identity alone.
 */
export type ExternalIdentity = {
  /** Stable IdP issuer URI / identifier. */
  issuer: string;
  /** Opaque subject within the issuer (stable across email changes). */
  subject: string;
  /**
   * Optional display email from the IdP.
   * Never used for account binding or for selecting the Core user.
   */
  email?: string | null;
};

/** Canonical binding key for plugin identity stores. */
export type ExternalIdentityBindingKey = {
  issuer: string;
  subject: string;
};

/**
 * Intermediate auth state returned after a verified external first factor.
 * Identical shape to post–email-confirm for an existing user.
 * Never includes a Bearer / access token.
 */
export type ExternalSignInAuthState = {
  authStateId: string;
  nextStep: "device_check" | "two_factor";
  userExists: true;
};

export type BeginExternalSignInInput = {
  /**
   * Core user already resolved by the plugin via issuer+subject binding.
   * Must not be derived from IdP email alone.
   */
  userId: string;
  /** Verified identity; binding key is issuer+subject only. */
  identity: ExternalIdentity;
  requestIp?: string | null;
  /** Truncated User-Agent for audit metadata only. */
  client?: string | null;
};

export class ExternalSignInError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * Normalize and validate the binding key.
 * Email is intentionally excluded from the returned key so an IdP email change
 * cannot rebind the account.
 */
export function externalIdentityBindingKey(
  identity: ExternalIdentity,
): ExternalIdentityBindingKey {
  const issuer = typeof identity.issuer === "string" ? identity.issuer.trim() : "";
  const subject = typeof identity.subject === "string" ? identity.subject.trim() : "";
  if (!issuer || !subject) {
    throw new ExternalSignInError(
      "EXTERNAL_SIGNIN_IDENTITY_INVALID",
      400,
      "external identity requires issuer and subject",
    );
  }
  return { issuer, subject };
}

/**
 * True when two identities share the same binding key (issuer+subject),
 * regardless of display email. Used by plugins and Core tests to prove that
 * an email change does not move the binding.
 */
export function externalIdentitiesShareBinding(
  a: ExternalIdentity,
  b: ExternalIdentity,
): boolean {
  const keyA = externalIdentityBindingKey(a);
  const keyB = externalIdentityBindingKey(b);
  return keyA.issuer === keyB.issuer && keyA.subject === keyB.subject;
}

export type ExternalSignInAuthService = Pick<
  AuthService,
  "beginExternalSignIn"
>;

/**
 * Complete a verified external first-factor proof.
 *
 * Security invariants (enforced here / by AuthService):
 * - Returns only intermediate auth state (authStateId + nextStep).
 * - Never issues a Bearer session or device trust.
 * - Never skips 2FA or device_check; nextStep mirrors email confirm.
 * - Never touches vault key material.
 * - userId comes from the plugin's issuer+subject binding; identity.email is ignored for mapping.
 */
export async function beginExternalSignIn(
  authService: ExternalSignInAuthService | null | undefined,
  input: BeginExternalSignInInput,
): Promise<ExternalSignInAuthState> {
  if (!authService) {
    throw new ExternalSignInError(
      "EXTERNAL_SIGNIN_UNAVAILABLE",
      503,
      "external sign-in is unavailable",
    );
  }
  // Validate binding shape up front (email must not be required).
  externalIdentityBindingKey(input.identity);
  try {
    return await authService.beginExternalSignIn(input);
  } catch (error) {
    if (error instanceof ExternalSignInError) {
      throw error;
    }
    const authError = error as AuthError;
    if (
      authError &&
      typeof authError.code === "string" &&
      typeof authError.statusCode === "number"
    ) {
      throw new ExternalSignInError(authError.code, authError.statusCode, authError.message);
    }
    throw error;
  }
}
