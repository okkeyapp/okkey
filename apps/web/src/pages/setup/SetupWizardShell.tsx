import type { WebMessageValues } from "@okkey/i18n";
import {
  authShellRootClassName,
  BodyGradient,
  cn,
  PopupMobileMenu,
  popupChromeSurfaceClassName,
  popupFooterActionsClassName,
  popupFooterShadowClassName,
  safeAreaPaddingClassName,
  ScrollArea,
  type PopupMenu,
} from "@okkey/ui";
import { useRef, type ComponentType, type ReactNode, type SVGProps } from "react";

import {
  useRadixScrollAreaScrolled,
  useRadixScrollAreaScrollEdges,
} from "../../hooks/useRadixScrollAreaScrolled";
import {
  SetupMailIcon,
  SetupRecoveryKeyIcon,
  SetupServerIcon,
  SetupShieldCheckIcon,
  SetupWorkspaceIcon,
} from "./setupWizardIcons";

export type SetupWizardNavStep = "mail" | "server" | "owner" | "password" | "recovery";

export const SETUP_WIZARD_NAV_STEPS: readonly SetupWizardNavStep[] = [
  "mail",
  "server",
  "owner",
  "password",
  "recovery",
] as const;

const STEP_ICONS: Record<SetupWizardNavStep, ComponentType<SVGProps<SVGSVGElement>>> = {
  mail: SetupMailIcon,
  server: SetupServerIcon,
  owner: SetupWorkspaceIcon,
  password: SetupShieldCheckIcon,
  recovery: SetupRecoveryKeyIcon,
};

/** Content card chrome — independent from the transparent sidebar. */
const setupContentChromeClassName = cn(
  "rounded-xl bg-background text-foreground",
  "shadow-[0_1px_3px_hsl(var(--shadow)/0.1)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.35)]",
  "max-md:rounded-none max-md:shadow-none",
  "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
);

type SetupWizardShellProps = {
  activeStep: SetupWizardNavStep;
  /** Highest step index the user may open (completed + current). */
  reachableIndex: number;
  onSelectStep: (step: SetupWizardNavStep) => void;
  t: (messageKey: string, values?: WebMessageValues) => string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
};

function stepIndex(step: SetupWizardNavStep): number {
  return SETUP_WIZARD_NAV_STEPS.indexOf(step);
}

/**
 * Setup wizard: transparent independent sidebar + content card with border/shadow.
 * Only the content column scrolls; footer stays in the content card.
 */
export function SetupWizardShell({
  activeStep,
  reachableIndex,
  onSelectStep,
  t,
  title,
  description,
  children,
  footer,
}: SetupWizardShellProps) {
  const contentScrollAreaRef = useRef<HTMLDivElement>(null);
  const headerScrolled = useRadixScrollAreaScrolled(contentScrollAreaRef, 0);
  const scrollEdges = useRadixScrollAreaScrollEdges(contentScrollAreaRef, activeStep);
  const hasDescription = description != null && description !== "";

  const menu: PopupMenu = {
    label: t("web.setupWizard.shellTitle"),
    activeItemId: activeStep,
    items: SETUP_WIZARD_NAV_STEPS.map((step) => {
      const index = stepIndex(step);
      const reachable = index <= reachableIndex;
      const Icon = STEP_ICONS[step];
      return {
        id: step,
        label: t(`web.setupWizard.step.${step}.title`),
        icon: <Icon className="size-4" />,
        disabled: !reachable,
        onSelect: () => {
          if (reachable) {
            onSelectStep(step);
          }
        },
      };
    }),
  };

  return (
    <div
      className={cn(
        "relative isolate max-w-[100vw] overflow-x-hidden bg-background text-foreground",
        authShellRootClassName,
        safeAreaPaddingClassName,
      )}
      data-testid="setup-wizard-shell"
    >
      <BodyGradient />
      <div className="relative z-[1] flex min-h-0 w-full flex-1 flex-col items-center justify-center p-[15px] max-md:p-0">
        <div
          className={cn(
            "mx-auto flex h-[calc(100dvh-30px)] w-full max-w-[min(900px,calc(100vw-30px))]",
            "max-md:mx-0 max-md:h-dvh max-md:max-w-none",
          )}
        >
          <aside
            className="hidden w-60 shrink-0 self-start p-2 md:block"
            aria-label={t("web.setupWizard.sidebarAria")}
          >
            <div className="h-8 min-w-0 px-2 text-xs font-medium leading-8 text-muted-foreground">
              <span className="block truncate">{t("web.setupWizard.shellTitle")}</span>
            </div>
            <ul className="flex min-w-0 flex-col gap-1">
              {SETUP_WIZARD_NAV_STEPS.map((step) => {
                const index = stepIndex(step);
                const active = step === activeStep;
                const reachable = index <= reachableIndex;
                const Icon = STEP_ICONS[step];
                return (
                  <li key={step}>
                    <button
                      type="button"
                      disabled={!reachable}
                      aria-current={active ? "step" : undefined}
                      onClick={() => {
                        if (reachable) {
                          onSelectStep(step);
                        }
                      }}
                      className={cn(
                        "flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-foreground outline-none transition-[background-color,color]",
                        "hover:bg-[rgba(0,0,0,0.05)] focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-[rgba(255,255,255,0.08)]",
                        active && "bg-[rgba(0,0,0,0.05)] font-medium dark:bg-[rgba(255,255,255,0.08)]",
                        !reachable && "pointer-events-none opacity-50",
                      )}
                    >
                      <Icon className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">
                        {t(`web.setupWizard.step.${step}.title`)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          <div className={setupContentChromeClassName}>
            <div
              className={cn(
                popupChromeSurfaceClassName,
                headerScrolled &&
                  "shadow-[0_1px_3px_rgba(0,0,0,0.1)] dark:shadow-[0_1px_0_0_rgb(255_255_255/0.12)]",
                "hidden shrink-0 px-4 pb-4 pt-4 md:block",
              )}
            >
              <h1 id="setup-wizard-title" className="text-base font-semibold leading-6 text-foreground">
                {title}
              </h1>
            </div>

            <div
              className={cn(
                popupChromeSurfaceClassName,
                headerScrolled &&
                  "shadow-[0_1px_3px_rgba(0,0,0,0.1)] dark:shadow-[0_1px_0_0_rgb(255_255_255/0.12)]",
                "shrink-0 border-b border-border px-4 pb-4 pt-4 md:hidden",
              )}
            >
              <PopupMobileMenu menu={menu} />
            </div>

            <ScrollArea ref={contentScrollAreaRef} className="min-h-0 flex-1 max-h-full">
              <div className="px-4 pt-4 md:hidden">
                <h1 className="text-base font-semibold leading-6 text-foreground">{title}</h1>
              </div>
              {hasDescription ? (
                <div className="px-4 pb-6 pt-2 md:pt-0">
                  <p className="text-sm leading-5 text-muted-foreground">{description}</p>
                </div>
              ) : null}
              <div className={cn("px-4 pb-4", hasDescription ? "pt-0" : "pt-4")}>{children}</div>
            </ScrollArea>

            {footer != null ? (
              <div
                className={cn(
                  popupChromeSurfaceClassName,
                  popupFooterShadowClassName(scrollEdges.fromBottom),
                  "flex w-full min-w-0 shrink-0 flex-wrap items-center justify-end gap-2",
                  "max-sm:flex-col max-sm:items-stretch",
                  "px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom,0px))] md:pb-4",
                )}
              >
                <div className={popupFooterActionsClassName}>{footer}</div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
