/**
 * @vitest-environment jsdom
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  KeyFieldOverlayPanel,
  keyFieldOverlayPanelPortaledScrollClassName,
} from "./key-field-overlay-panel.js";
import {
  KeyFieldPortaledOverlay,
  KeyFieldPortaledOverlayContext,
} from "./key-field-portaled-overlay.js";

afterEach(() => {
  cleanup();
});

function panelSurface(root: ParentNode | null): HTMLElement | null {
  if (!root) {
    return null;
  }
  const nodes = Array.from(root.querySelectorAll(".bg-popover"));
  // Arrow also uses bg-popover; the surface is the rounded content box with padding.
  return (
    (nodes.find(
      (node) =>
        node instanceof HTMLElement &&
        node.className.includes("rounded-md") &&
        node.className.includes("p-3"),
    ) as HTMLElement | undefined) ?? null
  );
}

describe("KeyFieldOverlayPanel portaled scroll", () => {
  it("exports a viewport max-height + overflow-y-auto class for the surface", () => {
    expect(keyFieldOverlayPanelPortaledScrollClassName).toContain("max-h-[calc(100dvh-1rem)]");
    expect(keyFieldOverlayPanelPortaledScrollClassName).toContain("overflow-y-auto");
    expect(keyFieldOverlayPanelPortaledScrollClassName).not.toContain("overflow-auto");
  });

  it("applies scroll classes on the surface when portaled, not overflow-hidden", () => {
    const { container } = render(
      <KeyFieldPortaledOverlayContext.Provider value={{ placement: "bottom", portaled: true }}>
        <KeyFieldOverlayPanel>
          <div>panel body</div>
        </KeyFieldOverlayPanel>
      </KeyFieldPortaledOverlayContext.Provider>,
    );
    const surface = panelSurface(container);
    expect(surface).toBeTruthy();
    expect(surface?.className).toContain("max-h-[calc(100dvh-1rem)]");
    expect(surface?.className).toContain("overflow-y-auto");
    expect(surface?.className).not.toContain("overflow-hidden");
  });

  it("keeps overflow-hidden on the surface when not portaled", () => {
    const { container } = render(
      <KeyFieldOverlayPanel>
        <div>inline panel</div>
      </KeyFieldOverlayPanel>,
    );
    const surface = panelSurface(container);
    expect(surface?.className).toContain("overflow-hidden");
    expect(surface?.className).not.toContain("overflow-y-auto");
  });

  it("renders the arrow outside the scrolling surface so -top-1.5 is not clipped", () => {
    const { container } = render(
      <KeyFieldPortaledOverlayContext.Provider value={{ placement: "bottom", portaled: true }}>
        <KeyFieldOverlayPanel>
          <div>panel body</div>
        </KeyFieldOverlayPanel>
      </KeyFieldPortaledOverlayContext.Provider>,
    );
    const root = container.firstElementChild;
    const arrow = root?.querySelector(":scope > span[aria-hidden]");
    const surface = panelSurface(root);
    expect(arrow).toBeTruthy();
    expect(arrow?.className).toContain("-top-1.5");
    expect(surface).toBeTruthy();
    expect(arrow?.parentElement).toBe(root);
    expect(surface?.contains(arrow as Node)).toBe(false);
  });
});

describe("KeyFieldPortaledOverlay container", () => {
  it("does not put overflow or max-h on the fixed portal shell", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    const anchorRef = { current: anchor };

    render(
      <KeyFieldPortaledOverlay open anchorRef={anchorRef}>
        <KeyFieldOverlayPanel>
          <div>portaled</div>
        </KeyFieldOverlayPanel>
      </KeyFieldPortaledOverlay>,
    );

    const portalShell = Array.from(document.body.querySelectorAll("div.fixed")).find((el) =>
      el.className.includes("z-floating"),
    );
    expect(portalShell).toBeTruthy();
    expect(portalShell?.className).toContain("fixed");
    expect(portalShell?.className).toContain("z-floating");
    expect(portalShell?.className).not.toContain("overflow-auto");
    expect(portalShell?.className).not.toContain("overflow-y-auto");
    expect(portalShell?.className).not.toContain("max-h-");

    const surface = panelSurface(portalShell ?? null);
    expect(surface?.className).toContain("max-h-[calc(100dvh-1rem)]");
    expect(surface?.className).toContain("overflow-y-auto");

    anchor.remove();
  });
});
