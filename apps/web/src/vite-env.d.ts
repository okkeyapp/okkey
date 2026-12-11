/// <reference types="vite/client" />

declare module "@okkey/crypto-wasm";

declare module "@okkey-enterprise/workspace-tenancy" {
  import type { WorkspaceTenancyModule } from "./workspace-features/tenancy-registry";
  const workspaceTenancyModule: WorkspaceTenancyModule;
  export default workspaceTenancyModule;
}

declare module "@okkey-enterprise/workspace-roles" {
  import type { WorkspaceSettingsRolesModule } from "./workspace-features/registry";
  const enterpriseRolesModule: WorkspaceSettingsRolesModule;
  export default enterpriseRolesModule;
}

declare module "@okkey-enterprise/workspace-profiles" {
  import type { WorkspaceSettingsProfilesModule } from "./workspace-features/registry";
  const enterpriseProfilesModule: WorkspaceSettingsProfilesModule;
  export default enterpriseProfilesModule;
}

declare module "@okkey-enterprise/workspace-capsules" {
  import type { WorkspaceSettingsCapsulesModule } from "./workspace-features/registry";
  const enterpriseCapsulesModule: WorkspaceSettingsCapsulesModule;
  export default enterpriseCapsulesModule;
}

declare module "@okkey-enterprise/legal" {
  import type { LegalModule } from "./workspace-features/legal-registry";
  const legalModule: LegalModule;
  export default legalModule;
}

declare module "@okkey-enterprise/workspace-plan" {
  import type { WorkspaceSettingsPlanModule } from "./workspace-features/plan-registry";
  const workspacePlanModule: WorkspaceSettingsPlanModule;
  export default workspacePlanModule;
}

declare module "@okkey-enterprise/account-recovery" {
  import type { AccountRecoveryEnterpriseModule } from "./account-recovery-features/registry";
  const accountRecoveryModule: AccountRecoveryEnterpriseModule;
  export default accountRecoveryModule;
}

declare module "@okkey-enterprise/monitoring" {
  import type { PasswordMonitoringModule } from "./monitoring-features/registry";
  const passwordMonitoringModule: PasswordMonitoringModule;
  export default passwordMonitoringModule;
}

declare module "@okkey-enterprise/external-signin" {
  import type { ExternalSignInModule } from "./auth-features/registry";
  const externalSignInModule: ExternalSignInModule;
  export default externalSignInModule;
}

declare module "@okkey-enterprise/recovery-crypto";
declare module "@okkey-enterprise/recovery-crypto-wasm";

interface ImportMetaEnv {
  /** Core API origin, e.g. http://localhost:4000 (must not be the Vite dev URL). */
  readonly VITE_API_BASE_URL?: string;
  /**
   * Optional device channel override for embedded shells (desktop `tauri dev` / build).
   * Ordinary browser sessions leave this unset.
   */
  readonly VITE_OKKEY_DEVICE_CHANNEL?: string;
  /** Set to "true" to show dev-only nav links in production builds. */
  readonly VITE_SHOW_DEV_LINKS?: string;
  /** Load enterprise web modules (default: false). */
  readonly VITE_ENTERPRISE_MODULES?: string;
  /**
   * Effective modules flag after Vite fail-closed sibling resolve.
   * Prefer this over `VITE_ENTERPRISE_MODULES` for entitlements.
   */
  readonly VITE_ENTERPRISE_MODULES_ACTIVE?: string;
  /** self_hosted (default) | saas — usually from the enterprise web env overlay. */
  readonly VITE_DEPLOYMENT_MODE?: string;
  /** GitHub repo slug for domain capabilities catalog (default: okkeyapp/domain-capabilities). */
  readonly VITE_DOMAIN_CAPABILITIES_REPO?: string;
  readonly VITE_DOMAIN_CAPABILITIES_BRANCH?: string;
  readonly VITE_DOMAIN_CAPABILITIES_MANIFEST_URL?: string;
  readonly VITE_DOMAIN_CAPABILITIES_CATALOG_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
