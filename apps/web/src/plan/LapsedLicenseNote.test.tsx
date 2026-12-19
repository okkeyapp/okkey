import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import LapsedLicenseNote from "./LapsedLicenseNote";

const t = (key: string) => key;

describe("LapsedLicenseNote", () => {
  it("renders the shared-vault renewal note by default", () => {
    render(
      <MemoryRouter>
        <LapsedLicenseNote t={t} />
      </MemoryRouter>,
    );
    const note = screen.getByTestId("lapsed-license-note");
    expect(note).toHaveAttribute("data-variant", "sharedVault");
    expect(note).toHaveTextContent("web.plan.lapsedSharedVaultPrefix");
    expect(screen.getByRole("link", { name: "web.plan.lapsedRenewLink" })).toHaveAttribute(
      "href",
      "/settings/plan",
    );
  });

  it("renders growth and module variants with the matching copy keys", () => {
    const { rerender } = render(
      <MemoryRouter>
        <LapsedLicenseNote t={t} variant="growth" />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("lapsed-license-note")).toHaveAttribute("data-variant", "growth");
    expect(screen.getByTestId("lapsed-license-note")).toHaveTextContent("web.plan.lapsedGrowthPrefix");
    expect(screen.getByRole("link", { name: "web.plan.lapsedRenewLink" })).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <LapsedLicenseNote t={t} variant="module" />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("lapsed-license-note")).toHaveAttribute("data-variant", "module");
    expect(screen.getByTestId("lapsed-license-note")).toHaveTextContent("web.plan.lapsedModulePrefix");
    expect(screen.getByRole("link", { name: "web.plan.lapsedModuleLink" })).toHaveAttribute(
      "href",
      "/settings/plan",
    );
  });
});
