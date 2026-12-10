import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const script = join(root, "scripts/check-web-nginx-cache-headers.mjs");

test("web nginx cache headers (TSK-511 / TSK-514)", () => {
  const nginx = spawnSync("sh", ["-c", "command -v nginx"], { encoding: "utf8" });
  const args = nginx.status === 0 ? [script, "--with-nginx"] : [script];
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /check-web-nginx-cache-headers: ok/);
});
