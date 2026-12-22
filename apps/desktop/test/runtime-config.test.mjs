import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(root, "..");
const webConfigPath = join(desktopRoot, "..", "web", "public", "config.js");
const libPath = join(desktopRoot, "src-tauri", "src", "lib.rs");

function loadConfigJs(windowSeed = {}) {
  const context = createContext({ window: { ...windowSeed } });
  runInContext(readFileSync(webConfigPath, "utf8"), context);
  return context.window;
}

test("config.js leaves a desktop-injected __OKKEY_RUNTIME__ intact", () => {
  const injected = Object.defineProperty({}, "apiBaseUrl", {
    value: "https://vault.example.com",
    writable: true,
    enumerable: true,
    configurable: true,
  });
  // Mimic Tauri initialization_script: non-writable window property.
  const seed = {};
  Object.defineProperty(seed, "__OKKEY_RUNTIME__", {
    value: injected,
    writable: false,
    configurable: false,
    enumerable: true,
  });

  const window = loadConfigJs(seed);
  assert.equal(window.__OKKEY_RUNTIME__, injected);
  assert.equal(window.__OKKEY_RUNTIME__.apiBaseUrl, "https://vault.example.com");
});

test("config.js installs an empty stub only when runtime config is missing", () => {
  const window = loadConfigJs({});
  assert.equal(typeof window.__OKKEY_RUNTIME__, "object");
  assert.ok(window.__OKKEY_RUNTIME__);
  assert.equal(Object.keys(window.__OKKEY_RUNTIME__).length, 0);
  assert.equal(
    Object.prototype.hasOwnProperty.call(window.__OKKEY_RUNTIME__, "apiBaseUrl"),
    false,
  );
});
test("desktop injection script defines non-writable __OKKEY_RUNTIME__ before page scripts", () => {
  const runtimeConfigSource = readFileSync(
    join(desktopRoot, "src-tauri", "security", "src", "runtime_config.rs"),
    "utf8",
  );
  const libSource = readFileSync(libPath, "utf8");
  assert.match(
    runtimeConfigSource,
    /channel:\\\"Desktop\\\"/,
  );
  assert.match(
    runtimeConfigSource,
    /Object\.defineProperty\(window,'__OKKEY_RUNTIME__',\{\{value:cfg,writable:false,configurable:false\}\}/,
  );
  assert.match(libSource, /initialization_script\(runtime_injection_script/);
  assert.match(libSource, /runtime_injection_script/);
  assert.match(libSource, /next_shell_window_label/);
});
