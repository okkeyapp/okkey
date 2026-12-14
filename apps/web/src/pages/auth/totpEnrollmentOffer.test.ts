import { ApiRequestError } from "@okkey/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { decideTotpEnrollmentOffer } from "./totpEnrollmentOffer";

/**
 * Real sign-in sequencing (not a stubbed always-OK status):
 * `GET /auth/two-factor/status` only succeeds after a trusted device bind.
 * Covers new-device login and re-login after Sign out (bind cleared).
 */
describe("decideTotpEnrollmentOffer sign-in flow", () => {
  let deviceBound: boolean;
  let enrollmentAllowed: boolean | undefined;
  let statusCallsBeforeBind: number;
  let bindCalls: number;
  let statusCalls: number;

  const authRequired = () =>
    new ApiRequestError("AUTH_REQUIRED", 401, {
      error: "AUTH_REQUIRED",
      message: "auth required",
      requestId: "req-1",
    });

  function createFlowDeps() {
    return {
      createCore: () =>
        ({
          getHttpClient: () => ({}),
        }) as never,
      resolveTrust: async () => {
        bindCalls += 1;
        deviceBound = true;
        return {
          status: "trusted" as const,
          deviceId: "device-1",
          approverDevices: [],
        };
      },
      getTwoFactorStatus: async () => {
        statusCalls += 1;
        if (!deviceBound) {
          statusCallsBeforeBind += 1;
          throw authRequired();
        }
        return {
          enabled: false,
          backupCodesRemaining: 0,
          backupCodesGeneratedAt: null,
          backupCodesExportedAt: null,
          enrollmentAllowed,
        };
      },
    };
  }

  async function runSignIn(): Promise<"show" | "skip"> {
    return decideTotpEnrollmentOffer("token-1", "user-1", createFlowDeps());
  }

  /** Same as Sign out wiping the tab bind, then a fresh master-password login. */
  function simulateSignOut() {
    deviceBound = false;
  }

  beforeEach(() => {
    deviceBound = false;
    enrollmentAllowed = undefined;
    statusCallsBeforeBind = 0;
    bindCalls = 0;
    statusCalls = 0;
  });

  it("with enrollment disallowed: no offer on new device or after Sign out re-login", async () => {
    enrollmentAllowed = false;

    expect(await runSignIn()).toBe("skip");
    expect(bindCalls).toBe(1);
    expect(statusCalls).toBe(1);
    expect(statusCallsBeforeBind).toBe(0);

    simulateSignOut();
    expect(await runSignIn()).toBe("skip");
    expect(bindCalls).toBe(2);
    expect(statusCalls).toBe(2);
    expect(statusCallsBeforeBind).toBe(0);
  });

  it("without enrollment hook (allowed): offer on new device and after Sign out re-login", async () => {
    enrollmentAllowed = true;

    expect(await runSignIn()).toBe("show");
    expect(bindCalls).toBe(1);
    expect(statusCalls).toBe(1);
    expect(statusCallsBeforeBind).toBe(0);

    simulateSignOut();
    expect(await runSignIn()).toBe("show");
    expect(bindCalls).toBe(2);
    expect(statusCalls).toBe(2);
    expect(statusCallsBeforeBind).toBe(0);
  });

  it("fail closed: status 401 before bind must not show the offer", async () => {
    enrollmentAllowed = true;
    const decision = await decideTotpEnrollmentOffer("token-1", "user-1", {
      createCore: () => ({ getHttpClient: () => ({}) }) as never,
      // Skip bind on purpose — reproduces the pre-fix bug path.
      resolveTrust: async () => ({
        status: "trusted",
        deviceId: "device-1",
        approverDevices: [],
      }),
      getTwoFactorStatus: async () => {
        throw authRequired();
      },
    });
    expect(decision).toBe("skip");
  });

  it("fail closed: non-trusted device skips the offer without calling status", async () => {
    const getStatus = vi.fn();
    const decision = await decideTotpEnrollmentOffer("token-1", "user-1", {
      createCore: () => ({ getHttpClient: () => ({}) }) as never,
      resolveTrust: async () => ({
        status: "pending",
        deviceId: "device-pending",
        approverDevices: [],
      }),
      getTwoFactorStatus: getStatus,
    });
    expect(decision).toBe("skip");
    expect(getStatus).not.toHaveBeenCalled();
  });

  it("legacy servers omitting enrollmentAllowed still show the offer after bind", async () => {
    enrollmentAllowed = undefined;
    expect(await runSignIn()).toBe("show");
  });
});
