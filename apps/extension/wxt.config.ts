import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "wxt";
import { extensionManifestPermissions } from "./src/lib/extensionManifestPermissions.ts";
import {
  readExtensionBuildEnv,
  resolveExtensionManifestBuild,
} from "./src/lib/extensionManifestBuild.ts";
import {
  DEV_BUILD_ENV,
  PRODUCT_VERSION_ENV,
  STORE_RELEASE_ENV,
  parseLastSubmittedStoreVersion,
  resolveExtensionManifestVersion,
} from "./src/lib/extensionStoreVersion.ts";
import { readExtensionStoreLocalesConfig } from "./src/lib/storeLocales.ts";

const repoRoot = path.resolve(__dirname, "../..");
const cryptoWasmSrc = path.resolve(repoRoot, "packages/crypto/dist/okkey_crypto_engine_bg.wasm");
const cryptoWasmPublic = path.resolve(__dirname, "public/okkey_crypto_engine_bg.wasm");
const buildEnv = readExtensionBuildEnv();

function readPackageVersion(pkgPath: string): string {
  const parsed: unknown = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || !("version" in parsed)) {
    throw new Error(`Package ${pkgPath} is missing a string version.`);
  }
  const version = parsed.version;
  if (typeof version !== "string") {
    throw new Error(`Package ${pkgPath} is missing a string version.`);
  }
  return version;
}

function syncCryptoWasmPublicAsset(): void {
  // Background SW must fetch a real extension URL (not Vite data: inline) under MV3 CSP.
  fs.mkdirSync(path.dirname(cryptoWasmPublic), { recursive: true });
  if (fs.existsSync(cryptoWasmSrc)) {
    fs.copyFileSync(cryptoWasmSrc, cryptoWasmPublic);
    return;
  }
  // A previous `yarn build:wasm` may already have copied the module into public/.
  // Store zips still require that file; fail only when neither copy exists.
  if (fs.existsSync(cryptoWasmPublic)) {
    return;
  }
  throw new Error(
    `Missing ${cryptoWasmSrc}. Run \`yarn build:wasm\` from the repo root before packaging the extension.`,
  );
}

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  srcDir: "src",
  outDir: "output",
  imports: false,
  manifestVersion: 3,
  hooks: {
    "build:before"() {
      syncCryptoWasmPublicAsset();
    },
  },
  // Store zips use the numeric manifest version computed from the product SemVer.
  // package.json stays a three-part SemVer (yarn workspaces reject a fourth component).
  zip: {
    name: "okkeyextension",
    // WXT 0.20.x: {{version}} = manifest.version (store numeric). No {{modeSuffix}} yet.
    artifactTemplate: "{{name}}-{{version}}-{{browser}}.zip",
    sourcesTemplate: "{{name}}-{{version}}-sources.zip",
    // AMO reviewers need a monorepo-shaped sources zip (not apps/extension alone).
    // See store/SOURCES.md for rebuild steps.
    sourcesRoot: repoRoot,
    // Narrow globs: WXT cannot exclude a subset of an include match
    // (`include || !exclude`), so avoid `apps/extension/**` / `packages/crypto/**`.
    includeSources: [
      "package.json",
      "yarn.lock",
      "rust-toolchain.toml",
      ".tool-versions",
      "AGENTS.md",
      "ARCHITECTURE.md",
      "README.md",
      "scripts/verify-crypto-bootstrap.mjs",
      "scripts/ensure-crypto-wasm-dist.mjs",
      // Extension (no output/, node_modules/, store screenshot assets, prebuilt wasm)
      "apps/extension/package.json",
      "apps/extension/wxt.config.ts",
      "apps/extension/tsconfig.json",
      "apps/extension/tailwind.config.ts",
      "apps/extension/postcss.config.js",
      "apps/extension/README.md",
      "apps/extension/src/**",
      "apps/extension/assets/**",
      "apps/extension/public/_locales/**",
      "apps/extension/public/fonts/**",
      "apps/extension/public/icons/**",
      "apps/extension/public/icon-*.png",
      "apps/extension/public/managed_schema.json",
      "apps/extension/scripts/store-version.ts",
      "apps/extension/scripts/ensure-store-wasm.mjs",
      "apps/extension/scripts/extension-id.mjs",
      "apps/extension/scripts/crx3-pack.mjs",
      "apps/extension/scripts/generate-update-xml.mjs",
      "apps/extension/scripts/generate-firefox-updates-json.mjs",
      "apps/extension/deploy/**",
      "apps/extension/store/*.md",
      "apps/extension/store/locales.json",
      "apps/extension/store/LAST_SUBMITTED_MANIFEST_VERSION",
      // Shared packages — sources only (rebuild dist / wasm)
      "packages/api/package.json",
      "packages/api/tsconfig.json",
      "packages/api/src/**",
      "packages/auth/package.json",
      "packages/auth/tsconfig.json",
      "packages/auth/src/**",
      "packages/crypto/package.json",
      "packages/crypto/tsconfig.json",
      "packages/crypto/README.md",
      "packages/crypto/scripts/**",
      "packages/crypto/src/**",
      "packages/i18n/package.json",
      "packages/i18n/tsconfig.json",
      "packages/i18n/scripts/**",
      "packages/i18n/src/**",
      "packages/email-templates/package.json",
      "packages/email-templates/tsconfig.json",
      "packages/email-templates/src/**",
      "packages/import/package.json",
      "packages/import/tsconfig.json",
      "packages/import/src/**",
      "packages/id/package.json",
      "packages/id/tsconfig.json",
      "packages/id/src/**",
      "packages/sync/package.json",
      "packages/sync/tsconfig.json",
      "packages/sync/src/**",
      "packages/types/package.json",
      "packages/types/tsconfig.json",
      "packages/types/src/**",
      "packages/ui/package.json",
      "packages/ui/tsconfig.json",
      "packages/ui/src/**",
      "packages/vault/package.json",
      "packages/vault/tsconfig.json",
      "packages/vault/src/**",
      "packages/vault-ui/package.json",
      "packages/vault-ui/tsconfig.json",
      "packages/vault-ui/src/**",
      // Rust crypto engine (no fuzz/)
      "rust/crypto-engine/Cargo.toml",
      "rust/crypto-engine/Cargo.lock",
      "rust/crypto-engine/src/**",
      // WXT 0.20 keeps a path when it matches includeSources, even if excludeSources
      // also matches (`include || !exclude`). Negate tests here so they stay out of
      // the AMO sources zip (see store/SOURCES.md).
      "!**/*.test.ts",
      "!**/*.test.tsx",
    ],
    // WXT filter is `includeMatch || !excludeMatch` (not a pure allowlist).
    // Excluding `**` forces only `includeSources` paths into the AMO sources zip.
    excludeSources: ["**"],
    // `.tool-versions` is listed in includeSources (explicit glob entry).
    dotSources: true,
  },
  manifest: ({ browser }) => {
    // Chrome / Edge / AMO: dotted integers only. No Chromium version_name and no beta
    // string in the manifest. Dev/local builds stay below the store floor. A store
    // build sets OKKEY_EXTENSION_STORE_RELEASE=1 or uses a root product version other
    // than the dev sentinel, then takes the fourth component from the product SemVer.
    const manifestVersion = resolveExtensionManifestVersion({
      rootVersion: readPackageVersion(path.join(repoRoot, "package.json")),
      extensionPackageVersion: readPackageVersion(path.join(__dirname, "package.json")),
      storeReleaseEnv: process.env[STORE_RELEASE_ENV],
      productVersionEnv: process.env[PRODUCT_VERSION_ENV],
      devBuildCounterEnv: process.env[DEV_BUILD_ENV],
      floor: parseLastSubmittedStoreVersion(
        fs.readFileSync(
          path.join(__dirname, "store/LAST_SUBMITTED_MANIFEST_VERSION"),
          "utf8",
        ),
      ),
    }).manifestVersion;
    // Firefox has no offscreen documents — clipboard clear uses navigator.clipboard in the
    // background (see extensionVaultLifecycle). HTTP auth permissions also differ:
    // Chromium uses webRequestAuthProvider; Firefox uses webRequestBlocking.
    // See store/PERMISSIONS.md and extensionManifestPermissions.
    const permissions = extensionManifestPermissions(browser);
    const manifestBuild = resolveExtensionManifestBuild({
      isolated: buildEnv.isolated,
      isolatedServerUrl: buildEnv.isolatedServerUrl,
      browser,
      firefoxSelfhostId: buildEnv.firefoxSelfhostId,
      firefoxUpdateUrl: buildEnv.firefoxUpdateUrl,
      chromiumUpdateUrl: buildEnv.chromiumUpdateUrl,
      selfhostFirefox: buildEnv.selfhostFirefox,
    });
    return {
      // Store listing languages come from store/locales.json + public/_locales/.
      // In-app UI still uses `@okkey/i18n` + chrome.storage (not browser.i18n).
      default_locale: readExtensionStoreLocalesConfig(__dirname).defaultLocale,
      name: "__MSG_extName__",
      description: "__MSG_extDescription__",
      version: manifestVersion,
      homepage_url: "https://github.com/okkeyapp/okkey",
      icons: {
        16: "icon-16.png",
        32: "icon-32.png",
        48: "icon-48.png",
        128: "icon-128.png",
      },
      action: {
        default_title: "__MSG_actionTitle__",
        default_icon: {
          16: "icon-16.png",
          32: "icon-32.png",
          48: "icon-48.png",
          128: "icon-128.png",
        },
      },
      permissions,
      // Enterprise managed policy schema (Chrome / Yandex / Firefox 3rdparty).
      storage: {
        managed_schema: "managed_schema.json",
      },
      // Crypto unlock instantiates WASM; MV3 default CSP is script-src 'self' only.
      content_security_policy: {
        // blob: required for decrypted favicon / workspace-logo object URLs in <img>.
        // Isolated builds pin connect-src to the configured server; store builds keep
        // broad http(s) for autofill and arbitrary self-hosted URLs.
        extension_pages:
          `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; img-src 'self' data: blob:; connect-src ${manifestBuild.connectSrc};`,
      },
      // E4: content scripts + autofill on arbitrary http(s) origins.
      host_permissions: ["<all_urls>"],
      // Self-hosted Chromium updates (gupdate XML). Store builds omit this.
      ...(manifestBuild.updateUrl && browser !== "firefox"
        ? { update_url: manifestBuild.updateUrl }
        : {}),
      // Required so web (localhost / self-host) can redirect into the PKCE callback
      // page. Without this, Chrome rewrites the navigation to chrome-extension://invalid/
      // and shows ERR_BLOCKED_BY_CLIENT.
      web_accessible_resources: [
        {
          // Content-script shadow DOM loads Inter + overlay icons via extension URLs.
          resources: [
            "auth-callback.html",
            "fonts/*",
            "icons/*",
          ],
          matches: ["http://*/*", "https://*/*"],
        },
      ],
      ...(browser === "firefox"
        ? {
            browser_specific_settings: {
              gecko: {
                id: manifestBuild.firefoxAddonId,
                // Built-in data-collection consent exists from Firefox 140; keep 121 for
                // API floor and document older-Firefox note in store/PERMISSIONS.md.
                strict_min_version: "121.0",
                // Required for new AMO submissions (MISSING_DATA_COLLECTION_PERMISSIONS).
                // Password-manager sync to the user-configured self-host transmits auth
                // material + uses tab URL / form DOM locally for autofill matching.
                data_collection_permissions: {
                  required: ["authenticationInfo", "browsingActivity", "websiteContent"],
                },
                // Self-distribution update manifest (updates.json). Store / AMO omits this.
                ...(manifestBuild.updateUrl ? { update_url: manifestBuild.updateUrl } : {}),
              },
            },
          }
        : {}),
    };
  },
  vite: () => {
    const manifestBuild = resolveExtensionManifestBuild({
      isolated: buildEnv.isolated,
      isolatedServerUrl: buildEnv.isolatedServerUrl,
      browser: "chrome",
      firefoxSelfhostId: buildEnv.firefoxSelfhostId,
      firefoxUpdateUrl: buildEnv.firefoxUpdateUrl,
      chromiumUpdateUrl: buildEnv.chromiumUpdateUrl,
      selfhostFirefox: buildEnv.selfhostFirefox,
    });
    return {
      // Same as apps/web: emit `.wasm` as build assets (required for crypto unlock).
      assetsInclude: ["**/*.wasm"],
      // Never inline wasm as data: URLs — MV3 SW CSP blocks fetch(data:application/wasm).
      build: {
        assetsInlineLimit: 0,
      },
      define: {
        "import.meta.env.OKKEY_EXTENSION_ISOLATED": JSON.stringify(buildEnv.isolated ? "1" : ""),
        "import.meta.env.OKKEY_SAAS_WEB_BASE_URL": JSON.stringify(manifestBuild.saasWebBaseUrl),
      },
      // Alias @okkey/* to source. Exclude them from prebundle so the popup does not
      // keep a stale dist (missing markdown preview / old click-to-copy default).
      optimizeDeps: {
        // Keep workspace packages on source aliases (avoid stale prebundles missing
        // MarkdownHtmlPreview / click-to-copy defaults). Prebundle marked/dompurify so
        // the popup markdown preview resolves cleanly under MV3.
        exclude: ["@okkey/ui", "@okkey/vault-ui", "@okkey/types", "@okkey/i18n"],
        include: ["marked", "dompurify"],
      },
      resolve: {
        alias: {
          "@": path.resolve(__dirname, "./src"),
          "@okkey/ui": path.resolve(repoRoot, "packages/ui/src"),
          "@okkey/vault-ui": path.resolve(repoRoot, "packages/vault-ui/src"),
          "@okkey/api": path.resolve(repoRoot, "packages/api/src"),
          "@okkey/auth": path.resolve(repoRoot, "packages/auth/src"),
          "@okkey/i18n": path.resolve(repoRoot, "packages/i18n/src"),
          "@okkey/types": path.resolve(repoRoot, "packages/types/src"),
          "@okkey/id": path.resolve(repoRoot, "packages/id/src"),
          "@okkey/crypto": path.resolve(repoRoot, "packages/crypto/src"),
          "@okkey/crypto-wasm": path.resolve(repoRoot, "packages/crypto/dist/okkey_crypto_engine.js"),
          "@okkey/vault": path.resolve(repoRoot, "packages/vault/src"),
          "@okkey/sync": path.resolve(repoRoot, "packages/sync/src"),
          "@okkey/sync/item-sync": path.resolve(repoRoot, "packages/sync/src/item-sync.ts"),
        },
      },
    };
  },
});
