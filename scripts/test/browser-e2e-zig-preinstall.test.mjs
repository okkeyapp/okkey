import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const workflow = readFileSync(join(root, ".github/workflows/browser-e2e.yml"), "utf8");

test("browser-e2e skips the Zig download only when zig and cc/ar wrappers are preinstalled", () => {
  const check = workflow.indexOf('command -v zig >/dev/null 2>&1');
  const download = workflow.indexOf('curl --proto');
  assert.ok(check > 0, "preinstall check missing");
  assert.ok(download > check, "download must follow the preinstall check");
  assert.match(workflow, /\[ "\$\(zig version 2>\/dev\/null\)" = "\$\{ZIG_VERSION\}" \]/);
  assert.match(workflow, /-x \/usr\/local\/bin\/cc/);
  assert.match(workflow, /-x \/usr\/local\/bin\/ar/);
});
