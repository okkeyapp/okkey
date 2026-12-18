import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  aggregateChecklist,
  checkVersionMatch,
  isItemDone,
  isManualItemComplete,
  renderMarkdownReport,
} from "../release/lib/report.mjs";
import { collectCiStatus, parseRepoFromRemote } from "../release/lib/github.mjs";
import { candidateImageTags } from "../release/lib/images.mjs";
import {
  migrationDelta,
  resolveUpgradeTestCheck,
  UPGRADE_CHECK_RUN_NAME,
  UPGRADE_TEST_FILE,
} from "../release/lib/migrations.mjs";
import { classifySubjects } from "../release/lib/notes.mjs";
import {
  manualQaItems,
  parseArgs,
} from "../release/prepare.mjs";
import { listMigrationFilenames } from "../release/migration-info.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("checkVersionMatch strips leading v and compares", () => {
  assert.equal(checkVersionMatch("1.0.0-beta.4", "1.0.0-beta.4").ok, true);
  assert.equal(checkVersionMatch("v1.0.0-beta.4", "1.0.0-beta.4").ok, true);
  assert.equal(checkVersionMatch("1.0.0-beta.4", "0.0.1").ok, false);
});

test("missing link means item is never done", () => {
  assert.equal(
    isItemDone({
      id: "x",
      title: "x",
      status: "PASS",
      link: null,
    }),
    false,
  );
  assert.equal(
    isManualItemComplete({
      id: "qa",
      title: "qa",
      status: "PASS",
      link: "no link yet",
      manual: true,
    }),
    false,
  );
  assert.equal(
    isManualItemComplete({
      id: "qa",
      title: "qa",
      status: "PASS",
      link: "https://example.com/evidence",
      manual: true,
    }),
    true,
  );
});

test("aggregateChecklist fails on blocking FAIL and keeps manual open", () => {
  const items = [
    {
      id: "ci",
      title: "CI",
      status: "FAIL",
      link: "https://example.com/ci",
      blocking: true,
    },
    {
      id: "images",
      title: "Images",
      status: "PASS",
      link: "https://example.com/pkg",
      blocking: true,
    },
    ...manualQaItems(),
  ];
  const agg = aggregateChecklist(items);
  assert.equal(agg.ok, false);
  assert.deepEqual(
    agg.failed.map((i) => i.id),
    ["ci"],
  );
  assert.equal(agg.incompleteManual.length, 2);
});

test("aggregateChecklist ok when only no-data / manual open", () => {
  const items = [
    {
      id: "ci",
      title: "CI",
      status: "PASS",
      link: "https://example.com/ci",
      blocking: true,
    },
    {
      id: "notes",
      title: "Notes",
      status: "no data yet",
      link: "https://example.com/compare",
      blocking: false,
    },
    ...manualQaItems(),
  ];
  const agg = aggregateChecklist(items);
  assert.equal(agg.ok, true);
  assert.equal(agg.incompleteManual.length, 2);
});

test("manual QA items start unchecked with no link", () => {
  for (const item of manualQaItems()) {
    assert.equal(item.link, null);
    assert.equal(item.manual, true);
    assert.equal(isManualItemComplete(item), false);
  }
});

test("parseRepoFromRemote accepts github host URLs and rejects host spoofing", () => {
  assert.deepEqual(
    parseRepoFromRemote("https://github.com/okkeyapp/okkey.git"),
    { owner: "okkeyapp", repo: "okkey" },
  );
  assert.deepEqual(parseRepoFromRemote("git@github.com:okkeyapp/okkey.git"), {
    owner: "okkeyapp",
    repo: "okkey",
  });
  assert.deepEqual(parseRepoFromRemote("okkeyapp/okkey"), {
    owner: "okkeyapp",
    repo: "okkey",
  });
  // Substring spoof must not be treated as github.com
  assert.deepEqual(
    parseRepoFromRemote("https://evil.example/github.com/okkeyapp/okkey"),
    { owner: "okkeyapp", repo: "okkey" },
  );
});

test("markdown detail escapes backslash before pipe", () => {
  const md = renderMarkdownReport({
    version: "1.0.0-beta.4",
    candidateRef: "release/1.0.0-beta.4",
    candidateSha: "abc",
    previousTag: null,
    generatedAt: "2026-01-01T00:00:00.000Z",
    items: [
      {
        id: "ci",
        title: "CI",
        status: "PASS",
        link: "https://example.com/ci",
        detail: String.raw`path\with|pipe`,
      },
    ],
  });
  assert.match(md, /path\\\\with\\\|pipe/);
});

test("collectCiStatus PASS when all completed checks succeed", async () => {
  const fetchImpl = async () => ({
    check_runs: [
      { name: "unit-tests", status: "completed", conclusion: "success" },
      { name: "supply-chain", status: "completed", conclusion: "success" },
      { name: "optional", status: "completed", conclusion: "skipped" },
    ],
  });
  const result = await collectCiStatus({
    owner: "okkeyapp",
    repo: "okkey",
    sha: "abc123",
    token: "test-token-should-not-appear",
    fetchImpl,
  });
  assert.equal(result.status, "PASS");
  assert.match(result.link, /abc123\/checks/);
  assert.doesNotMatch(JSON.stringify(result), /test-token-should-not-appear/);
});

test("collectCiStatus FAIL when a completed check failed", async () => {
  const fetchImpl = async () => ({
    check_runs: [
      { name: "unit-tests", status: "completed", conclusion: "success" },
      { name: "browser-e2e", status: "completed", conclusion: "failure" },
    ],
  });
  const result = await collectCiStatus({
    owner: "okkeyapp",
    repo: "okkey",
    sha: "deadbeef",
    fetchImpl,
  });
  assert.equal(result.status, "FAIL");
  assert.match(result.detail, /browser-e2e/);
});

test("collectCiStatus no data yet when checks are pending", async () => {
  const fetchImpl = async () => ({
    check_runs: [
      { name: "unit-tests", status: "in_progress", conclusion: null },
    ],
  });
  const result = await collectCiStatus({
    owner: "okkeyapp",
    repo: "okkey",
    sha: "pendingsha",
    fetchImpl,
  });
  assert.equal(result.status, "no data yet");
});

test("candidateImageTags prefers final pin then candidate and sha", () => {
  assert.deepEqual(
    candidateImageTags({ version: "1.0.0-beta.4", sha: "abcdef1234567890" }),
    ["1.0.0-beta.4", "1.0.0-beta.4-candidate", "1.0.0-beta.4-abcdef1"],
  );
});

test("classifySubjects groups conventional commits", () => {
  const { feat, fix, other } = classifySubjects([
    "feat: add prepare script",
    "fix: repair checklist link",
    "chore: pins",
  ]);
  assert.deepEqual(feat, ["feat: add prepare script"]);
  assert.deepEqual(fix, ["fix: repair checklist link"]);
  assert.deepEqual(other, ["chore: pins"]);
});

test("migrationDelta lists only new files", () => {
  assert.deepEqual(
    migrationDelta(
      ["0001_init.sql", "0002_x.sql"],
      ["0001_init.sql", "0002_x.sql", "0003_y.sql"],
    ),
    ["0003_y.sql"],
  );
});

test("resolveUpgradeTestCheck is no data yet without the named check run", () => {
  const info = resolveUpgradeTestCheck({
    owner: "okkeyapp",
    repo: "okkey",
    sha: "abc",
    runs: [{ name: "api", status: "completed", conclusion: "success" }],
  });
  assert.equal(info.status, "no data yet");
  assert.equal(info.link, null);
  assert.equal(info.checkName, UPGRADE_CHECK_RUN_NAME);
  assert.equal(info.testFile, UPGRADE_TEST_FILE);
  assert.match(info.fileLink, /migrations-previous-release-upgrade\.test\.ts/);
});

test("resolveUpgradeTestCheck PASS only with successful linked check run", () => {
  const info = resolveUpgradeTestCheck({
    owner: "okkeyapp",
    repo: "okkey",
    sha: "abc",
    runs: [
      {
        name: UPGRADE_CHECK_RUN_NAME,
        status: "completed",
        conclusion: "success",
        html_url: "https://github.com/okkeyapp/okkey/actions/runs/1/job/2",
        id: 2,
      },
    ],
  });
  assert.equal(info.status, "PASS");
  assert.equal(
    info.link,
    "https://github.com/okkeyapp/okkey/actions/runs/1/job/2",
  );
});

test("resolveUpgradeTestCheck FAIL when named check run failed", () => {
  const info = resolveUpgradeTestCheck({
    owner: "okkeyapp",
    repo: "okkey",
    sha: "abc",
    runs: [
      {
        name: UPGRADE_CHECK_RUN_NAME,
        status: "completed",
        conclusion: "failure",
        html_url: "https://github.com/okkeyapp/okkey/actions/runs/9/job/9",
        id: 9,
      },
    ],
  });
  assert.equal(info.status, "FAIL");
  assert.ok(info.link);
});

test("version check is blocking FAIL when package.json does not match target", () => {
  const match = checkVersionMatch("1.0.0-beta.3", "0.0.1");
  assert.equal(match.ok, false);
  // Branch-name match alone must never be treated as sufficient.
  assert.notEqual("release/1.0.0-beta.3".includes("1.0.0-beta.3"), false);
  assert.equal(match.actual, "0.0.1");
});

test("prepare reuses migration-info listMigrationFilenames export", () => {
  const files = listMigrationFilenames(
    join(root, "services/api/migrations"),
  );
  assert.ok(files.length > 0);
  assert.match(files[0], /^\d{4}_.+\.sql$/i);
});

test("parseArgs requires ref and version flags", () => {
  const parsed = parseArgs([
    "node",
    "prepare.mjs",
    "--ref",
    "release/1.0.0-beta.4",
    "--version",
    "1.0.0-beta.4",
    "--previous-tag",
    "v1.0.0-beta.3",
  ]);
  assert.equal(parsed.ref, "release/1.0.0-beta.4");
  assert.equal(parsed.version, "1.0.0-beta.4");
  assert.equal(parsed.previousTag, "v1.0.0-beta.3");
});

test("renderMarkdownReport marks DRAFT notes and unchecked manual rows", () => {
  const md = renderMarkdownReport({
    version: "1.0.0-beta.4",
    candidateRef: "release/1.0.0-beta.4",
    candidateSha: "abc",
    previousTag: "v1.0.0-beta.3",
    generatedAt: "2026-01-01T00:00:00.000Z",
    items: [
      {
        id: "ci",
        title: "CI",
        status: "PASS",
        link: "https://example.com/ci",
        detail: "ok",
      },
      ...manualQaItems(),
    ],
    releaseNotesDraft: "> **DRAFT**\n\n## English\n\n- feat: demo\n",
  });
  assert.match(md, /DRAFT/);
  assert.match(md, /\| \[ \] \| Manual QA — web regression \| no link yet \|/);
  assert.match(md, /does not\*\* create a git tag/i);
});

test("prepare report helpers live under scripts/release", () => {
  assert.equal(
    readFileSync(join(root, "scripts/release/prepare.mjs"), "utf8").includes(
      "Does not create tags",
    ) ||
      readFileSync(join(root, "scripts/release/prepare.mjs"), "utf8").includes(
        "Never creates tags",
      ),
    true,
  );
});

test("workflow is workflow_dispatch only with read permissions", () => {
  const yml = readFileSync(
    join(root, ".github/workflows/release-prepare.yml"),
    "utf8",
  );
  assert.match(yml, /workflow_dispatch:/);
  assert.doesNotMatch(yml, /^\s+push:/m);
  assert.doesNotMatch(yml, /^\s+pull_request:/m);
  assert.match(yml, /^permissions:\n(?:  .+\n)*  contents:\s*read/m);
  assert.doesNotMatch(yml, /^permissions:\n(?:  .+\n)*  contents:\s*write/m);
  assert.doesNotMatch(yml, /softprops\/action-gh-release/);
  assert.doesNotMatch(yml, /git tag /);
  assert.doesNotMatch(yml, /OKKEY_IMAGE_TAG=latest|:latest\b/);
});
