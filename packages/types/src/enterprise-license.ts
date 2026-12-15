/**
 * Public / workspace enterprise-license shapes shared between Core probes and
 * the optional enterprise plugin routes.
 */

/** Allowlisted keys for GET /public/enterprise-license (plugin route). */
export const PUBLIC_ENTERPRISE_LICENSE_KEYS = [
  "enterpriseLicenseLapsed",
  "licenseActive",
  "buildPastUpdatesUntil",
  "requestId",
] as const;

export type PublicEnterpriseLicenseKey = (typeof PUBLIC_ENTERPRISE_LICENSE_KEYS)[number];

export type PublicEnterpriseLicenseResponse = {
  enterpriseLicenseLapsed: boolean;
  licenseActive: boolean;
  /** Signed license present but this build is after updates-until. */
  buildPastUpdatesUntil: boolean;
  requestId: string;
};

/** Build the anonymous allowlist body (never seats, modules, or dates). */
export function buildPublicEnterpriseLicenseResponse(input: {
  enterpriseLicenseLapsed: boolean;
  licenseActive: boolean;
  buildPastUpdatesUntil?: boolean;
  requestId: string;
}): PublicEnterpriseLicenseResponse {
  return {
    enterpriseLicenseLapsed: input.enterpriseLicenseLapsed === true,
    licenseActive: input.licenseActive === true,
    buildPastUpdatesUntil: input.buildPastUpdatesUntil === true,
    requestId: input.requestId,
  };
}

/**
 * Optional release fields on GET /workspaces/:id/enterprise-license `license`.
 * Pass-through from the plugin when present; otherwise null / false.
 */
export type EnterpriseLicenseReleaseFields = {
  buildReleasedAt: string | null;
  buildPastUpdatesUntil: boolean;
};

/** Normalize plugin-provided release fields (absent → null / false). */
export function normalizeEnterpriseLicenseReleaseFields(
  input?: Partial<EnterpriseLicenseReleaseFields> | null,
): EnterpriseLicenseReleaseFields {
  const raw = typeof input?.buildReleasedAt === "string" ? input.buildReleasedAt.trim() : "";
  return {
    buildReleasedAt: raw !== "" ? raw : null,
    buildPastUpdatesUntil: input?.buildPastUpdatesUntil === true,
  };
}
