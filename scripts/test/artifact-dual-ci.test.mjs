import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const workflowDir = join(root, ".github/workflows");
const GH = "github.server_url == 'https://github.com'";
const NON_GH = "github.server_url != 'https://github.com'";
const V4_PIN = /^(actions\/(?:up|down)load-artifact)@([0-9a-f]{40}) # v4/;
const V3_PIN = /^(actions\/(?:up|down)load-artifact)@([0-9a-f]{40}) # v3/;

const workflows = readdirSync(workflowDir)
  .filter((name) => name.endsWith(".yml"))
  .map((name) => ({ name, lines: readFileSync(join(workflowDir, name), "utf8").split("\n") }));

function artifactSteps() {
  const steps = [];
  for (const { name, lines } of workflows) {
    lines.forEach((line, index) => {
      const uses = line.match(/^\s+uses: (actions\/(?:up|down)load-artifact@.*)$/);
      if (!uses) return;
      let start = index;
      while (start > 0 && !/^      - name: /.test(lines[start])) start -= 1;
      const block = lines.slice(start, index + 1).join("\n");
      steps.push({ file: name, uses: uses[1], block });
    });
  }
  return steps;
}

test("every artifact step is gated by server_url with a matching action pin", () => {
  const steps = artifactSteps();
  assert.ok(steps.length > 0);
  for (const step of steps) {
    const gate = step.block.match(/^\s+if: (.*)$/m);
    assert.ok(gate, `${step.file}: artifact step without if: ${step.uses}`);
    if (V4_PIN.test(step.uses)) {
      assert.ok(gate[1].includes(GH), `${step.file}: v4 artifact step must require ${GH}`);
    } else {
      assert.match(step.uses, V3_PIN, `${step.file}: unexpected artifact pin ${step.uses}`);
      assert.ok(gate[1].includes(NON_GH), `${step.file}: v3 artifact step must require ${NON_GH}`);
    }
  }
});

test("every v4 artifact step has a non-GitHub v3 counterpart", () => {
  for (const { name, lines } of workflows) {
    const v4Count = lines.filter((line) => V4_PIN.test(line.trim().replace(/^uses: /, ""))).length;
    const v3Count = lines.filter((line) => V3_PIN.test(line.trim().replace(/^uses: /, ""))).length;
    assert.equal(v3Count, v4Count, `${name}: v3 and v4 artifact steps must pair up`);
  }
});

test("v3 artifact steps do not use v4-only inputs", () => {
  for (const step of artifactSteps()) {
    if (!V3_PIN.test(step.uses)) continue;
    assert.doesNotMatch(
      step.block,
      /^\s+(overwrite|compression-level|include-hidden-files|pattern|merge-multiple):/m,
      `${step.file}: v4-only input on v3 step`,
    );
  }
});
