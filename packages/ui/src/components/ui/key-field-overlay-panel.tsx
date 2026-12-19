import * as React from "react";

import { cn } from "../../lib/utils.js";
import { KeyFieldPortaledOverlayContext } from "./key-field-portaled-overlay.js";

export type KeyFieldOverlayPanelProps = React.ComponentPropsWithoutRef<"div"> & {
  placement?: "top" | "bottom";
  portaled?: boolean;
};

export const keyFieldOverlayPanelClassName = cn("absolute left-0 top-full z-50 mt-2");

/** Viewport-constrained scroll lives on the surface so the arrow and box-shadow are not clipped. */
export const keyFieldOverlayPanelPortaledScrollClassName =
  "max-h-[calc(100dvh-1rem)] overflow-y-auto";

const keyFieldOverlayPanelSurfaceClassName = cn(
  "relative rounded-md bg-popover p-3 text-popover-foreground",
  "shadow-[0_4px_16px_hsl(var(--shadow)/0.1),0_0_0_1px_hsl(var(--shadow)/0.05)]",
  "dark:shadow-[0_8px_28px_rgba(0,0,0,0.45),0_0_0_3px_rgba(255,255,255,0.1)]",
);

export function KeyFieldOverlayPanel({
  className,
  children,
  placement: placementProp,
  portaled: portaledProp,
  ...props
}: KeyFieldOverlayPanelProps) {
  const portaledContext = React.useContext(KeyFieldPortaledOverlayContext);
  const portaled = portaledProp ?? portaledContext.portaled;
  const placement = placementProp ?? portaledContext.placement;

  return (
    <div
      className={cn(!portaled && keyFieldOverlayPanelClassName, portaled && "relative")}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      {...props}
    >
      <span
        className={cn(
          "absolute left-4 z-10 size-3 rotate-45 bg-popover",
          placement === "bottom"
            ? "-top-1.5 shadow-[-1px_-1px_0_rgba(0,0,0,0.05)] dark:shadow-[-1px_-1px_0_rgba(255,255,255,0.1)]"
            : "-bottom-1.5 shadow-[1px_1px_0_rgba(0,0,0,0.05)] dark:shadow-[1px_1px_0_rgba(255,255,255,0.1)]",
        )}
        aria-hidden
      />
      <div
        className={cn(
          keyFieldOverlayPanelSurfaceClassName,
          portaled ? keyFieldOverlayPanelPortaledScrollClassName : "overflow-hidden",
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}
