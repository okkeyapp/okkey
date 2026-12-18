import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const workflow = readFileSync(
  join(root, ".github/workflows/verify-core-release-signing.yml"),
  "utf8",
);

test("verify-core-release-signing workflow signs with the release secret and never publishes", () => {
  assert.match(workflow, /workflow_dispatch/);
  assert.match(workflow, /secrets\.OKKEY_CORE_RELEASE_SIGNING_KEY/);
  assert.match(workflow, /build-core-release-package\.ts/);
  assert.match(
    workflow,
    /upload-artifact@[0-9a-f]{40} # v4/,
  );
  assert.match(workflow, /name: core-update-signing-test/);
  assert.match(workflow, /resolveTrustedCorePublicKey/);
  assert.match(workflow, /verifyOfflinePackage/);
  assert.match(workflow, /embedded default/);
  assert.doesNotMatch(workflow, /gh release /);
  assert.doesNotMatch(workflow, /--tags|git tag /);
  assert.doesNotMatch(
    workflow,
    /OKKEY_CORE_RELEASE_SIGNING_KEY.*echo|echo.*OKKEY_CORE_RELEASE_SIGNING_KEY=/,
  );
  assert.match(
    workflow,
    /Secret OKKEY_CORE_RELEASE_SIGNING_KEY is not available to this pull_request run/,
  );
});
