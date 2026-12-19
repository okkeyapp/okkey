import { formatWebMessage } from "@okkey/i18n";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import DemoDisabledControl from "./DemoDisabledControl";

describe("DemoDisabledControl", () => {
  it("renders children without a wrapper when not disabled", () => {
    render(
      <DemoDisabledControl disabled={false} hint="hint">
        <button type="button">Action</button>
      </DemoDisabledControl>,
    );
    expect(screen.getByRole("button", { name: "Action" })).toBeInTheDocument();
    expect(screen.queryByTestId("demo-disabled-control")).not.toBeInTheDocument();
  });

  it("wraps disabled children with a tooltip trigger", () => {
    render(
      <DemoDisabledControl disabled hint={formatWebMessage("en", "web.demo.actionUnavailable")}>
        <button type="button" disabled>
          Action
        </button>
      </DemoDisabledControl>,
    );
    expect(screen.getByTestId("demo-disabled-control")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Action" })).toBeDisabled();
  });
});
