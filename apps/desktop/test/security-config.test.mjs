import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(root, "..");
const policyPath = join(desktopRoot, "src-tauri", "security-policy.json");
const tauriConfPath = join(desktopRoot, "src-tauri", "tauri.conf.json");
const capabilityPath = join(
  desktopRoot,
  "src-tauri",
  "capabilities",
  "main-window.json",
);

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function originKey(rawUrl) {
  const url = new URL(rawUrl);
  const port = url.port ? `:${url.port}` : "";
  return `${url.protocol}//${url.hostname}${port}`;
}

function isNavigationAllowed(rawUrl, policy) {
  return policy.allowedOrigins.includes(originKey(rawUrl));
}

test("security policy keep IPC allowlist empty for shell step", () => {
  const policy = readJson(policyPath);
  assert.deepEqual(policy.ipc.allowedCommands, []);
  assert.equal(
    policy.allowedOrigins.some((origin) => origin === "http://localhost:5173"),
    true,
  );
  assert.equal(
    policy.allowedOrigins.some((origin) => origin === "https://tauri.localhost"),
    true,
  );
  assert.equal(
    policy.allowedOrigins.some((origin) => {
      try {
        return new URL(origin).port === "4000";
      } catch {
        return false;
      }
    }),
    false,
    "API must not be a navigation origin",
  );
});

test("navigation allowlist accepts web UI origins and rejects strangers", () => {
  const policy = readJson(policyPath);
  assert.equal(isNavigationAllowed("http://localhost:5173/auth", policy), true);
  assert.equal(isNavigationAllowed("tauri://localhost/index.html", policy), true);
  assert.equal(isNavigationAllowed("https://tauri.localhost/", policy), true);
  assert.equal(isNavigationAllowed("https://evil.example/", policy), false);
  assert.equal(isNavigationAllowed("http://localhost:4000/api", policy), false);
  assert.equal(isNavigationAllowed("file:///etc/passwd", policy), false);
});

test("tauri.conf CSP is present and capabilities stay permission-empty", () => {
  const conf = readJson(tauriConfPath);
  const capability = readJson(capabilityPath);

  assert.equal(conf.build.devUrl, "http://localhost:5173");
  assert.equal(conf.build.frontendDist, "../../web/dist");
  assert.equal(conf.app.withGlobalTauri, false);

  const csp = conf.app.security.csp;
  assert.ok(csp, "production CSP must be configured");
  assert.match(String(csp["script-src"]), /wasm-unsafe-eval/);
  assert.match(String(csp["default-src"]), /'self'/);
  assert.match(String(csp["object-src"]), /'none'/);
  assert.match(String(csp["frame-ancestors"]), /'none'/);

  const devCsp = conf.app.security.devCsp;
  assert.ok(devCsp, "dev CSP must be configured for the Vite origin");
  assert.match(String(devCsp["connect-src"]), /localhost/);

  assert.deepEqual(conf.app.security.capabilities, ["main-window"]);
  assert.equal(capability.identifier, "main-window");
  assert.deepEqual(capability.windows, ["main"]);
  assert.deepEqual(
    capability.permissions,
    [],
    "shell step must not grant IPC permissions",
  );
});

test("desktop shell reuses apps/web instead of a forked frontend tree", () => {
  const conf = readJson(tauriConfPath);
  assert.match(conf.build.beforeDevCommand, /run-web-dev\.mjs/);
  assert.match(conf.build.beforeBuildCommand, /build-frontend\.mjs/);
  assert.equal(conf.build.frontendDist, "../../web/dist");
});

test("desktop server URL accessor stays isolated for TSK-499 swap", () => {
  const accessorPath = join(desktopRoot, "src", "serverUrl.mjs");
  const source = readFileSync(accessorPath, "utf8");
  assert.match(source, /export function getConfiguredServerUrl/);
  assert.match(source, /TSK-499/);
  // Accessor must not take secrets as inputs or persist key material.
  assert.equal(/\bmasterPassword\b/.test(source), false);
  assert.equal(/\bvaultKey\b/.test(source), false);
  assert.equal(/localStorage|indexedDB/.test(source), false);
});
