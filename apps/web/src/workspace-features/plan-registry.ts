import type { WebMessageValues } from "@okkey/i18n";
import type { ComponentType } from "react";

export type WorkspaceSettingsPlanSectionProps = {
  workspaceId: string;
  planTier: string | null | undefined;
  t: (messageKey: string, values?: WebMessageValues) => string;
  canRequest: boolean;
  /** Workspace display name for license-request auto fields (optional). */
  workspaceName?: string;
  /**
   * After a successful self-hosted license upload or replacement, re-probe
   * `GET /public/features` so sidebar plan badges and plan-gated screens
   * update without a full page reload. Optional for backward compatibility.
   */
  onEnterpriseLicenseChanged?: () => void | Promise<void>;
};

/**
 * Enterprise may replace Core’s self-hosted FREE plan notice.
 * Props stay backward compatible ({@link WorkspaceSettingsPlanSectionProps}).
 * - Confirmed hosted: full catalog + change-plan popup (`plan_tier`)
 * - Self-hosted with license management available (plugin loaded): EE license
 *   panel for every license state (absent / invalid / expired / active).
 *   `planTier` is still passed; the panel owns status / fingerprint / upload UI.
 *   Call {@link WorkspaceSettingsPlanSectionProps.onEnterpriseLicenseChanged}
 *   after a successful license upload / replacement.
 * - Self-hosted without the plugin: Core sales request (FREE)
 */
export type WorkspaceSettingsPlanModule = {
  PlanSection: ComponentType<WorkspaceSettingsPlanSectionProps> | null;
};
