import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetBackendEnterpriseModulesActiveForTests,
  setBackendDeploymentMode,
  setBackendEnterpriseModulesActive,
  webDisplayPlanTier,
  webEnterpriseModuleReadOnly,
} from "./planEntitlements";
import { planTierLabel } from "./planTierLabel";
import { useWebPlanEntitlementsRevision } from "./useWebPlanEntitlementsRevision";

vi.stubEnv("VITE_DEPLOYMENT_MODE", "self_hosted");
vi.stubEnv("VITE_ENTERPRISE_MODULES_ACTIVE", "true");

function PlanBadgeProbe({ workspace }: { workspace: { planTier?: string | null } }) {
  useWebPlanEntitlementsRevision();
  return (
    <div>
      <span data-testid="plan-badge">{planTierLabel(webDisplayPlanTier(workspace), (key) => key)}</span>
      <span data-testid="monitoring-locked">
        {webEnterpriseModuleReadOnly(workspace, "monitoring") ? "locked" : "open"}
      </span>
    </div>
  );
}

describe("useWebPlanEntitlementsRevision", () => {
  beforeEach(() => {
    resetBackendEnterpriseModulesActiveForTests();
    setBackendDeploymentMode("self_hosted");
  });

  it("updates sidebar plan badge and monitoring gate after modules become active (no reload)", async () => {
    setBackendEnterpriseModulesActive(false);

    render(<PlanBadgeProbe workspace={{ planTier: "FREE" }} />);
    expect(screen.getByTestId("plan-badge")).toHaveTextContent("plan.free");
    expect(screen.getByTestId("monitoring-locked")).toHaveTextContent("locked");

    await act(async () => {
      setBackendEnterpriseModulesActive(true);
    });

    expect(screen.getByTestId("plan-badge")).toHaveTextContent("plan.enterprise");
    expect(screen.getByTestId("monitoring-locked")).toHaveTextContent("open");
  });
});
