import { AuthClient } from "@okkey/auth";
import type { CoreApiClient } from "@okkey/api";

import { createAuthenticatedCoreClient } from "../../api/client";
import { resolveDeviceTrust, type DeviceTrustSnapshot } from "../../auth/deviceTrust";

export type TotpEnrollmentOfferDecision = "show" | "skip";

export type TotpEnrollmentOfferDeps = {
  createCore?: (accessToken: string) => CoreApiClient;
  resolveTrust?: (core: CoreApiClient, userId: string) => Promise<DeviceTrustSnapshot>;
  getTwoFactorStatus?: (core: CoreApiClient) => Promise<{ enrollmentAllowed?: boolean }>;
};

/**
 * Decide whether to show the post–master-password authenticator offer.
 *
 * Must run only after (or as part of) binding a trusted device: `GET /auth/two-factor/status`
 * uses `sessionIfDeviceTrusted` and returns 401 for an unbound Bearer.
 *
 * Fail closed: any trust failure, non-trusted device, or status error → skip the offer.
 * When status succeeds, treat missing `enrollmentAllowed` as allowed (legacy servers).
 */
export async function decideTotpEnrollmentOffer(
  accessToken: string,
  userId: string,
  deps: TotpEnrollmentOfferDeps = {},
): Promise<TotpEnrollmentOfferDecision> {
  try {
    const createCore = deps.createCore ?? createAuthenticatedCoreClient;
    const resolveTrust = deps.resolveTrust ?? resolveDeviceTrust;
    const getStatus =
      deps.getTwoFactorStatus ??
      (async (core: CoreApiClient) => {
        const auth = new AuthClient(core.getHttpClient());
        return auth.getTwoFactorStatus();
      });

    const core = createCore(accessToken);
    const trust = await resolveTrust(core, userId);
    if (trust.status !== "trusted") {
      return "skip";
    }
    const status = await getStatus(core);
    return status.enrollmentAllowed === false ? "skip" : "show";
  } catch {
    return "skip";
  }
}
