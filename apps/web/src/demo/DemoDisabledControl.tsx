import { cn, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@okkey/ui";
import type { ReactNode } from "react";

/**
 * Wraps a disabled control so hover/focus still shows a localized demo-mode hint.
 * Disabled native controls do not receive pointer events; the outer span carries the tooltip.
 */
export default function DemoDisabledControl({
  disabled,
  hint,
  children,
  className,
}: {
  disabled: boolean;
  hint: string;
  children: ReactNode;
  className?: string;
}) {
  if (!disabled) {
    return <>{children}</>;
  }

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className={cn("inline-flex max-w-full", className)} data-testid="demo-disabled-control">
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent>{hint}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
