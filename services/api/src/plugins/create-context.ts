import type { IncomingMessage } from "node:http";

import type { PlanFeature } from "@okkey/types";

import { createCapsuleCrypto } from "../capsule/access-crypto.ts";
import type { ApiConfig } from "../config.ts";
import { effectiveDeploymentMode } from "../deployment-mode.ts";
import type { EmailTemplateService } from "../email/service.ts";
import type { HttpApp } from "../http.ts";
import {
  workspaceHasPlanFeature,
  workspacePlanFeatureWriteDecision,
} from "../plan-entitlements.ts";
import { markCallerSessionRecoveryProved } from "./recovery-session.ts";
import {
  beginExternalSignIn,
  type BeginExternalSignInInput,
  type ExternalSignInAuthService,
} from "./external-signin.ts";
import {
  createPluginOutboundMailApi,
  type PluginOutboundMailApi,
} from "./outbound-mail.ts";
import { buildPluginConfig, type PluginConfig } from "./plugin-config.ts";
import type { ApiEnterprisePluginContext } from "./types.ts";

export type PluginEmailTemplatesSource = Pick<
  EmailTemplateService,
  | "sendWorkspaceInvite"
  | "sendDeviceRecoveryApprovalRequestBestEffort"
  | "sendContactRecoveryReleaseRequestBestEffort"
  | "sendTrustedContactInviteBestEffort"
>;

export type BuildEnterprisePluginContextInput = {
  app: HttpApp;
  config: ApiConfig;
  /**
   * Shared allowlisted config for every plugin on this API process.
   * Callers should build once via {@link buildPluginConfig} and reuse.
   */
  pluginConfig: PluginConfig;
  resolveUserId: ApiEnterprisePluginContext["resolveUserId"];
  resolveUserIdAllowUnboundDevice: ApiEnterprisePluginContext["resolveUserIdAllowUnboundDevice"];
  postgres: ApiEnterprisePluginContext["postgres"];
  redis?: ApiEnterprisePluginContext["redis"];
  publicAppBaseUrl?: string;
  resolvePublicAppBaseUrl?: ApiEnterprisePluginContext["resolvePublicAppBaseUrl"];
  emailTemplates?: PluginEmailTemplatesSource;
  geoIp?: ApiEnterprisePluginContext["geoIp"];
  repositories: ApiEnterprisePluginContext["repositories"];
  services: ApiEnterprisePluginContext["services"];
  outboundMail: PluginOutboundMailApi;
  sessionService?: {
    markRecoveryProved(accessToken: string, userId: string): Promise<unknown>;
  };
  resolveSessionAllowUnboundDevice?: (
    req: IncomingMessage,
  ) => Promise<{ accessToken: string; userId: string } | null>;
  onSessionRecoveryProved?: (method: string) => void;
  /**
   * Auth service for {@link ApiEnterprisePluginContext.beginExternalSignIn}.
   * Omit in tests that do not exercise external first-factor.
   */
  authService?: ExternalSignInAuthService | null;
};

/**
 * Project email template helpers to a plain object of bound methods.
 * Avoids exposing the full EmailTemplateService (and its sender) on the plugin graph.
 */
export function projectPluginEmailTemplates(
  templates: PluginEmailTemplatesSource | null | undefined,
): ApiEnterprisePluginContext["emailTemplates"] {
  if (!templates) {
    return undefined;
  }
  return {
    sendWorkspaceInvite: templates.sendWorkspaceInvite.bind(templates),
    sendDeviceRecoveryApprovalRequestBestEffort:
      templates.sendDeviceRecoveryApprovalRequestBestEffort.bind(templates),
    sendContactRecoveryReleaseRequestBestEffort:
      templates.sendContactRecoveryReleaseRequestBestEffort.bind(templates),
    sendTrustedContactInviteBestEffort:
      templates.sendTrustedContactInviteBestEffort.bind(templates),
  };
}

/**
 * Project GeoIP lookup to a plain object so the plugin graph does not retain
 * the concrete lookup implementation beyond the `lookup` method.
 */
export function projectPluginGeoIp(
  geoIp: ApiEnterprisePluginContext["geoIp"] | null | undefined,
): ApiEnterprisePluginContext["geoIp"] {
  if (!geoIp) {
    return undefined;
  }
  return {
    lookup: geoIp.lookup.bind(geoIp),
  };
}

/**
 * Build the enterprise plugin register context.
 * Shared by `createApiApp` and tests so the graph cannot drift.
 */
export function buildEnterprisePluginContext(
  input: BuildEnterprisePluginContextInput,
): ApiEnterprisePluginContext {
  const {
    app,
    config,
    pluginConfig,
    resolveUserId,
    resolveUserIdAllowUnboundDevice,
    postgres,
    redis,
    publicAppBaseUrl,
    resolvePublicAppBaseUrl,
    emailTemplates,
    geoIp,
    repositories,
    services,
    outboundMail,
    sessionService,
    resolveSessionAllowUnboundDevice,
    onSessionRecoveryProved,
    authService,
  } = input;

  const capsuleCrypto = createCapsuleCrypto(config.sessionSecret);

  return {
    app,
    config: pluginConfig,
    capsuleCrypto,
    resolveUserId,
    resolveUserIdAllowUnboundDevice,
    markSessionRecoveryProved: (req, markInput) => {
      if (!sessionService || !resolveSessionAllowUnboundDevice) {
        return Promise.resolve(false);
      }
      return markCallerSessionRecoveryProved(req, markInput, {
        resolveSession: resolveSessionAllowUnboundDevice,
        markRecoveryProved: (accessToken, userId) =>
          sessionService.markRecoveryProved(accessToken, userId),
        onMarked: onSessionRecoveryProved,
      });
    },
    postgres,
    redis,
    publicAppBaseUrl,
    resolvePublicAppBaseUrl,
    emailTemplates: projectPluginEmailTemplates(emailTemplates),
    geoIp: projectPluginGeoIp(geoIp),
    repositories,
    services,
    assertEnterpriseModuleWrite: (workspace, feature: PlanFeature) =>
      workspacePlanFeatureWriteDecision(config, workspace, feature),
    hasPlanFeature: (workspace, feature: PlanFeature) =>
      workspaceHasPlanFeature(config, workspace, feature),
    beginExternalSignIn: (input: BeginExternalSignInInput) =>
      beginExternalSignIn(authService, input),
    setEnterpriseLicenseVerified: (verified) => {
      config.enterpriseLicenseVerified = verified;
      pluginConfig.enterpriseLicenseVerified = verified;
      if (verified) {
        config.enterpriseLicenseLapsed = false;
        pluginConfig.enterpriseLicenseLapsed = false;
        config.enterpriseLicenseBuildPastUpdatesUntil = false;
        pluginConfig.enterpriseLicenseBuildPastUpdatesUntil = false;
      }
    },
    setEnterpriseLicenseLapsed: (lapsed) => {
      config.enterpriseLicenseLapsed = lapsed;
      pluginConfig.enterpriseLicenseLapsed = lapsed;
    },
    setEnterpriseLicenseExpiresAt: (expiresAtIso) => {
      const normalized =
        typeof expiresAtIso === "string" && expiresAtIso.trim() !== ""
          ? expiresAtIso.trim()
          : null;
      config.enterpriseLicenseExpiresAt = normalized;
      pluginConfig.enterpriseLicenseExpiresAt = normalized;
    },
    setEnterpriseLicenseBuildPastUpdatesUntil: (past) => {
      const next = past === true;
      config.enterpriseLicenseBuildPastUpdatesUntil = next;
      pluginConfig.enterpriseLicenseBuildPastUpdatesUntil = next;
    },
    isOutboundMailActive: () => outboundMail.isOutboundMailActive(),
    sendOutboundEmail: (message) => outboundMail.sendOutboundEmail(message),
    setHostedDeploymentConfirmed: (confirmed) => {
      config.hostedDeploymentConfirmed = confirmed;
      pluginConfig.hostedDeploymentConfirmed = confirmed;
      config.deploymentMode = effectiveDeploymentMode(config);
      pluginConfig.deploymentMode = config.deploymentMode;
    },
  };
}

export { buildPluginConfig, createPluginOutboundMailApi };
