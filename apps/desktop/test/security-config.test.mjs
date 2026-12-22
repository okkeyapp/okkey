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
const libRsPath = join(desktopRoot, "src-tauri", "src", "lib.rs");
const runtimeConfigPath = join(
  desktopRoot,
  "src-tauri",
  "security",
  "src",
  "runtime_config.rs",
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

test("security policy allowlists only server-url IPC commands", () => {
  const policy = readJson(policyPath);
  assert.deepEqual(policy.ipc.allowedCommands, [
    "get_server_url",
    "set_server_url",
    "clear_server_url",
    "show_server_settings",
    "continue_with_server_url",
  ]);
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

test("tauri.conf CSP allows https API hosts and server-url capability is narrow", () => {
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
  assert.match(String(csp["connect-src"]), /https:/);

  const devCsp = conf.app.security.devCsp;
  assert.ok(devCsp, "dev CSP must be configured for the Vite origin");
  assert.match(String(devCsp["connect-src"]), /localhost/);
  assert.match(String(devCsp["connect-src"]), /https:/);

  assert.deepEqual(conf.app.security.capabilities, ["main-window"]);
  assert.equal(capability.identifier, "main-window");
  assert.deepEqual(capability.windows, ["main", "main-swap"]);
  assert.deepEqual(capability.permissions, ["core:default", "allow-server-url"]);
});

test("desktop shell reuses apps/web instead of a forked frontend tree", () => {
  const conf = readJson(tauriConfPath);
  assert.match(conf.build.beforeDevCommand, /run-web-dev\.mjs/);
  assert.match(conf.build.beforeBuildCommand, /build-frontend\.mjs/);
  assert.equal(conf.build.frontendDist, "../../web/dist");
});

test("runtime inject uses getServerUrl-backed apiBaseUrl and Desktop channel", () => {
  const runtimeConfig = readFileSync(runtimeConfigPath, "utf8");
  const libRs = readFileSync(libRsPath, "utf8");
  assert.match(runtimeConfig, /fn runtime_injection_script/);
  assert.match(runtimeConfig, /apiBaseUrl/);
  assert.match(runtimeConfig, /channel:\\\"Desktop\\\"/);
  assert.match(libRs, /runtime_injection_script/);
  assert.match(libRs, /load_server_url/);
  // Must not bake a second URL store or env-only accessor into the shell.
  assert.equal(libRs.includes("getConfiguredServerUrl"), false);
  assert.equal(libRs.includes("serverUrl.mjs"), false);
});

test("main window is created in Rust so initialization_script can inject runtime config", () => {
  const conf = readJson(tauriConfPath);
  const main = conf.app.windows.find((window) => window.label === "main");
  assert.ok(main, "main window config must exist");
  assert.equal(
    main.create,
    false,
    "create:false lets setup attach initialization_script before every load/reload",
  );

  const libSource = readFileSync(libRsPath, "utf8");
  assert.match(libSource, /initialization_script\(/);
  assert.match(libSource, /runtime_injection_script/);
  assert.equal(
    /win\.eval\(&script\)/.test(libSource),
    false,
    "post-navigation eval retry injection must be removed",
  );
  assert.equal(
    /for delay_ms in \[0_u64, 50, 200, 500\]/.test(libSource),
    false,
    "eval retry delay loop must be removed",
  );
});

test("server URL continue creates the replacement window before destroying the previous one", () => {
  const libSource = readFileSync(libRsPath, "utf8");
  const openFn = libSource.match(
    /fn open_web_ui_with_server_url[\s\S]*?\nfn apply_stored_or_settings/,
  );
  assert.ok(openFn, "open_web_ui_with_server_url must be present");
  const body = openFn[0];
  const createAt = body.search(/create_shell_window\(/);
  const destroyAt = body.search(/destroy_window_if_present\(/);
  assert.ok(createAt >= 0, "must create the replacement shell window");
  assert.ok(destroyAt >= 0, "must destroy the previous shell window");
  assert.ok(
    createAt < destroyAt,
    "create-before-destroy avoids a zero-window Tauri exit on Save and continue",
  );
  assert.match(body, /next_shell_window_label/);
  assert.equal(
    /destroy_main_window_if_present\(app\)\s*;/.test(body),
    false,
    "must not destroy the only window before creating its replacement",
  );
});
