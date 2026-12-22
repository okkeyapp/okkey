import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { bundleContainsSaasHost } from "./extensionBuildFlags.ts";
import {
  FIREFOX_SELFHOST_ADDON_ID_DEFAULT,
  FIREFOX_STORE_ADDON_ID,
  STORE_SAAS_WEB_BASE_URL,
  readExtensionBuildEnv,
  resolveExtensionConnectSrc,
  resolveExtensionManifestBuild,
} from "./extensionManifestBuild.ts";

const libDir = path.dirname(fileURLToPath(import.meta.url));

test("store connect-src stays broad for autofill / arbitrary self-hosts", () => {
  assert.equal(resolveExtensionConnectSrc({ isolated: false }), "'self' http: https:");
});

test("isolated connect-src requires and pins the configured server origin", () => {
  assert.throws(() => resolveExtensionConnectSrc({ isolated: true }), /ISOLATED_SERVER_URL/);
  assert.equal(
    resolveExtensionConnectSrc({
      isolated: true,
      isolatedServerUrl: "https://vault.example.com/app",
    }),
    "'self' https://vault.example.com",
  );
});

test("isolated manifest build clears SaaS URL and tightens CSP", () => {
  const result = resolveExtensionManifestBuild({
    isolated: true,
    isolatedServerUrl: "https://vault.example.com",
    browser: "chrome",
    chromiumUpdateUrl: "https://extensions.example.com/update.xml",
  });
  assert.equal(result.saasWebBaseUrl, "");
  assert.equal(result.connectSrc, "'self' https://vault.example.com");
  assert.equal(result.updateUrl, "https://extensions.example.com/update.xml");
  assert.equal(bundleContainsSaasHost(result.saasWebBaseUrl), false);
});

test("store manifest build keeps SaaS URL and store Firefox id", () => {
  const result = resolveExtensionManifestBuild({
    isolated: false,
    browser: "firefox",
  });
  assert.equal(result.saasWebBaseUrl, STORE_SAAS_WEB_BASE_URL);
  assert.equal(result.firefoxAddonId, FIREFOX_STORE_ADDON_ID);
  assert.equal(result.updateUrl, undefined);
  assert.match(result.connectSrc, /http: https:/);
});

test("firefox self-host build uses separate add-on id and update_url", () => {
  const result = resolveExtensionManifestBuild({
    isolated: true,
    isolatedServerUrl: "https://vault.example.com",
    browser: "firefox",
    selfhostFirefox: true,
    firefoxUpdateUrl: "https://extensions.example.com/updates.json",
    firefoxSelfhostId: "extension-selfhost@okkey.io",
  });
  assert.equal(result.firefoxAddonId, "extension-selfhost@okkey.io");
  assert.equal(result.updateUrl, "https://extensions.example.com/updates.json");
  assert.equal(result.firefoxAddonId, FIREFOX_SELFHOST_ADDON_ID_DEFAULT);
});

test("readExtensionBuildEnv parses isolated and firefox self-host flags", () => {
  const env = readExtensionBuildEnv({
    OKKEY_EXTENSION_ISOLATED: "1",
    OKKEY_EXTENSION_ISOLATED_SERVER_URL: "https://vault.example.com",
    OKKEY_EXTENSION_FIREFOX_UPDATE_URL: "https://extensions.example.com/updates.json",
    OKKEY_EXTENSION_CRX_UPDATE_URL: "https://extensions.example.com/update.xml",
  });
  assert.equal(env.isolated, true);
  assert.equal(env.selfhostFirefox, true);
  assert.equal(env.isolatedServerUrl, "https://vault.example.com");
  assert.equal(env.firefoxUpdateUrl, "https://extensions.example.com/updates.json");
  assert.equal(env.chromiumUpdateUrl, "https://extensions.example.com/update.xml");
});

test("isolated runtime modules do not hardcode the SaaS URL", () => {
  const runtimeFiles = [
    "extensionBuildFlags.ts",
    "deviceChannel.ts",
    "managedPolicy.ts",
    "okkeyWebAppOrigin.ts",
  ];
  for (const name of runtimeFiles) {
    const text = fs.readFileSync(path.join(libDir, name), "utf8");
    assert.equal(
      bundleContainsSaasHost(text),
      false,
      `${name} must not contain https://okkey.app (inject via Vite define / env only)`,
    );
  }
});

test("bundleContainsSaasHost detects working SaaS URLs only", () => {
  assert.equal(bundleContainsSaasHost('fetch("https://okkey.app/api")'), true);
  assert.equal(bundleContainsSaasHost("okkey.appShell.sidebarExpanded"), false);
  assert.equal(bundleContainsSaasHost("alexzorin@okkey.app"), false);
});
