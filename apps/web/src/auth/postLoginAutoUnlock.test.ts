import { describe, expect, it } from "vitest";

import { decidePostLoginAutoUnlock } from "./postLoginAutoUnlock";

const base = {
  hasPendingPassword: true,
  unlockAttemptInFlight: false,
  accessToken: "token",
  userId: "user-1",
  deviceTrustStatus: "trusted" as const,
  vaultUnlocked: false,
  vaultUnlockBootstrapLoading: false,
};

describe("decidePostLoginAutoUnlock", () => {
  it("attempts unlock for trusted device with bundle ready (normal / demo / after 2FA)", () => {
    expect(decidePostLoginAutoUnlock(base)).toBe("attempt_unlock");
  });

  it("waits while device trust is still checking", () => {
    expect(
      decidePostLoginAutoUnlock({
        ...base,
        deviceTrustStatus: "checking",
      }),
    ).toBe("wait");
  });

  it("waits while the vault bundle is still loading", () => {
    expect(
      decidePostLoginAutoUnlock({
        ...base,
        vaultUnlockBootstrapLoading: true,
      }),
    ).toBe("wait");
  });

  it("wipes immediately when the device needs manual approval (pending)", () => {
    expect(
      decidePostLoginAutoUnlock({
        ...base,
        deviceTrustStatus: "pending",
      }),
    ).toBe("wipe");
  });

  it("wipes for blocked, rejected, and error device states", () => {
    for (const deviceTrustStatus of ["blocked", "rejected", "error"] as const) {
      expect(
        decidePostLoginAutoUnlock({
          ...base,
          deviceTrustStatus,
        }),
      ).toBe("wipe");
    }
  });

  it("wipes when the vault is already unlocked", () => {
    expect(
      decidePostLoginAutoUnlock({
        ...base,
        vaultUnlocked: true,
      }),
    ).toBe("wipe");
  });

  it("is a noop when email-code login never retained a password", () => {
    expect(
      decidePostLoginAutoUnlock({
        ...base,
        hasPendingPassword: false,
        unlockAttemptInFlight: false,
      }),
    ).toBe("noop");
  });

  it("waits while an unlock attempt is in flight after the password was taken", () => {
    expect(
      decidePostLoginAutoUnlock({
        ...base,
        hasPendingPassword: false,
        unlockAttemptInFlight: true,
      }),
    ).toBe("wait");
  });

  it("waits until a session exists", () => {
    expect(
      decidePostLoginAutoUnlock({
        ...base,
        accessToken: null,
        userId: null,
      }),
    ).toBe("wait");
  });
});
