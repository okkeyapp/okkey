import { describe, expect, it } from "vitest";

import { hasPlanFeature } from "@okkey/types";

import externalSignInModule from "@okkey-enterprise/external-signin";

import { isSignInSsoSlotVisible } from "./registry";

describe("external sign-in module stub", () => {
  it("registers no SSO slot in open core", () => {
    expect(externalSignInModule.SignInWithSsoSlot).toBeNull();
  });

  it("hides the slot on FREE and without a plugin", () => {
    expect(
      isSignInSsoSlotVisible({
        slotRegistered: externalSignInModule.SignInWithSsoSlot != null,
        planHasSso: hasPlanFeature("FREE", "sso"),
      }),
    ).toBe(false);

    expect(
      isSignInSsoSlotVisible({
        slotRegistered: false,
        planHasSso: hasPlanFeature("ENTERPRISE", "sso"),
      }),
    ).toBe(false);

    expect(
      isSignInSsoSlotVisible({
        slotRegistered: true,
        planHasSso: hasPlanFeature("FREE", "sso"),
      }),
    ).toBe(false);
  });

  it("shows the slot only when a plugin registers it and the plan grants sso", () => {
    expect(
      isSignInSsoSlotVisible({
        slotRegistered: true,
        planHasSso: hasPlanFeature("ENTERPRISE", "sso"),
      }),
    ).toBe(true);

    expect(
      isSignInSsoSlotVisible({
        slotRegistered: true,
        planHasSso: hasPlanFeature("FREE", "sso", {
          deploymentMode: "self_hosted",
          enterpriseModulesActive: true,
        }),
      }),
    ).toBe(true);
  });
});
