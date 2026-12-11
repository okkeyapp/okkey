import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  areaForPaths,
  collectPullRequests,
  extractChangelogBody,
  extractPrNumbers,
  productSemverToStoreVersion,
  run,
  sectionKeyForCommit,
  parseConventional,
  upsertChangelogSection,
} from "../generate-release-notes.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const scriptPath = join(root, "scripts", "generate-release-notes.mjs");
const templateSource = readFileSync(
  join(root, "docs", "release-notes.template.md"),
  "utf8",
);

function git(cwd, args, opts = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Release Notes Test",
      GIT_AUTHOR_EMAIL: "release-notes-test@example.com",
      GIT_COMMITTER_NAME: "Release Notes Test",
      GIT_COMMITTER_EMAIL: "release-notes-test@example.com",
      ...opts.env,
    },
  });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr || result.stdout}`,
    );
  }
  return result.stdout.trim();
}

function initFixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), "okkey-release-notes-"));
  git(dir, ["init"]);
  git(dir, ["checkout", "-b", "main"]);
  mkdirSync(join(dir, "docs", "releases"), { recursive: true });
  mkdirSync(join(dir, "apps", "web", "src"), { recursive: true });
  mkdirSync(join(dir, "services", "api", "src"), { recursive: true });
  mkdirSync(join(dir, "services", "api", "migrations"), { recursive: true });
  mkdirSync(join(dir, "services", "api", "test", "fixtures"), { recursive: true });
  mkdirSync(join(dir, "deploy", "docker"), { recursive: true });
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  mkdirSync(join(dir, "apps", "extension", "src"), { recursive: true });
  writeFileSync(join(dir, "docs", "release-notes.template.md"), templateSource);
  writeFileSync(
    join(dir, "services", "api", "migrations", "0001_init.sql"),
    "-- fixture init\n",
  );
  writeFileSync(
    join(dir, "services", "api", "migrations", "0002_followup.sql"),
    "-- fixture followup\n",
  );
  writeFileSync(
    join(dir, "services", "api", "test", "fixtures", "previous-release-migrations.json"),
    `${JSON.stringify(
      {
        releaseTag: "v1.0.0-beta.1",
        migrations: [{ filename: "0001_init.sql", sha256: "fixture" }],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(dir, "CHANGELOG.md"),
    `# Changelog

All notable changes are reviewed in docs/releases before sync.

`,
  );
  writeFileSync(join(dir, "README.md"), "fixture\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "chore: initial fixture"]);
  git(dir, ["tag", "v1.0.0-beta.1"]);
  return dir;
}

function commitFile(dir, relativePath, contents, message) {
  const absolute = join(dir, relativePath);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, contents);
  git(dir, ["add", relativePath]);
  git(dir, ["commit", "-m", message]);
}

test("productSemverToStoreVersion mirrors extension store mapping", () => {
  assert.equal(productSemverToStoreVersion("1.0.0-beta.2"), "1.0.0.2");
  assert.equal(productSemverToStoreVersion("v1.0.0-beta.3"), "1.0.0.3");
  assert.equal(productSemverToStoreVersion("1.0.0-rc.1"), "1.0.0.101");
  assert.equal(productSemverToStoreVersion("1.0.0"), "1.0.0.1000");
});

test("extractPrNumbers collects every (#N) and area/type helpers work", () => {
  assert.deepEqual(extractPrNumbers("feat: foo (#10) (#12)"), [10, 12]);
  assert.equal(areaForPaths(["apps/web/src/App.tsx"]), "Web");
  assert.equal(areaForPaths(["services/api/src/x.ts"]), "API / self-host");
  assert.equal(areaForPaths(["deploy/docker/install.sh"]), "Deploy / images / CI");
  assert.equal(areaForPaths([".github/workflows/ci.yml"]), "Deploy / images / CI");
  assert.equal(areaForPaths(["apps/extension/src/x.ts"]), "Extension");
  assert.equal(areaForPaths(["docs/install.md"]), "Docs");
  assert.equal(
    sectionKeyForCommit(parseConventional("chore: tune ci (#9)")),
    "under_the_hood",
  );
  assert.equal(
    sectionKeyForCommit(parseConventional("Not conventional at all (#8)")),
    "other",
  );
});

test("collectPullRequests dedupes cherry-pick PR numbers and skips merges / release chores", () => {
  const dir = initFixtureRepo();
  try {
    commitFile(
      dir,
      "apps/web/src/a.ts",
      "a\n",
      "feat: add web banner (#101)",
    );
    commitFile(
      dir,
      "apps/web/src/b.ts",
      "b\n",
      "feat: add web banner (#101) (#202)",
    );
    commitFile(
      dir,
      "services/api/src/c.ts",
      "c\n",
      "fix: harden rate limit (#303)",
    );
    commitFile(
      dir,
      "docs/note.md",
      "docs\n",
      "Update install wording without conventional type (#404)",
    );
    commitFile(
      dir,
      "deploy/docker/x.sh",
      "x\n",
      "chore: release 1.0.0-beta.2",
    );
    // Merge commit with two parents — must be ignored even with (#999).
    git(dir, ["checkout", "-b", "topic"]);
    commitFile(dir, "apps/web/src/m.ts", "m\n", "feat: side branch (#888)");
    git(dir, ["checkout", "main"]);
    git(dir, [
      "merge",
      "--no-ff",
      "-m",
      "Merge pull request #999 from okkeyapp/topic",
      "topic",
    ]);

    const prs = collectPullRequests(dir, "v1.0.0-beta.1", "HEAD");
    const numbers = prs.map((p) => p.number);
    assert.deepEqual(numbers, [101, 202, 303, 404, 888]);
    assert.equal(prs.find((p) => p.number === 101).area, "Web");
    assert.equal(prs.find((p) => p.number === 202).area, "Web");
    assert.equal(prs.find((p) => p.number === 303).section, "fix");
    assert.equal(prs.find((p) => p.number === 404).section, "other");
    assert.ok(!numbers.includes(999));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("draft write refuses overwrite unless --force", () => {
  const dir = initFixtureRepo();
  try {
    commitFile(
      dir,
      "apps/web/src/feat.ts",
      "feat\n",
      "feat: first draft item (#11)",
    );

    const first = run(
      [
        "node",
        scriptPath,
        "--from",
        "v1.0.0-beta.1",
        "--to",
        "HEAD",
        "--version",
        "1.0.0-beta.2",
        "--root",
        dir,
      ],
      { root: dir },
    );
    assert.equal(first.mode, "draft");
    const draftPath = join(dir, "docs", "releases", "v1.0.0-beta.2.md");
    const firstBody = readFileSync(draftPath, "utf8");
    assert.match(firstBody, /Draft, needs human review/i);
    assert.match(firstBody, /OKKEY_REF=v1\.0\.0-beta\.2/);
    assert.match(firstBody, /OKKEY_IMAGE_TAG=1\.0\.0-beta\.2/);
    assert.match(firstBody, /1\.0\.0\.2/);
    assert.match(
      firstBody,
      /compare\/v1\.0\.0-beta\.1\.\.\.v1\.0\.0-beta\.2/,
    );
    assert.match(firstBody, /#11/);
    assert.match(firstBody, /Last migration: `0002_followup\.sql`/);
    assert.match(firstBody, /Minimum version you can upgrade from: `1\.0\.0-beta\.1`/);
    assert.match(firstBody, /DB rollback: no/);
    assert.equal(first.migrationInfo.lastMigration, "0002_followup.sql");
    assert.equal(first.migrationInfo.minimumUpgradeFrom, "1.0.0-beta.1");
    assert.equal(first.migrationInfo.dbRollback, false);

    assert.throws(
      () =>
        run(
          [
            "node",
            scriptPath,
            "--from",
            "v1.0.0-beta.1",
            "--to",
            "HEAD",
            "--version",
            "1.0.0-beta.2",
            "--root",
            dir,
          ],
          { root: dir },
        ),
      /already exists/,
    );

    commitFile(
      dir,
      "services/api/src/more.ts",
      "more\n",
      "fix: second draft item (#12)",
    );
    run(
      [
        "node",
        scriptPath,
        "--from",
        "v1.0.0-beta.1",
        "--to",
        "HEAD",
        "--version",
        "1.0.0-beta.2",
        "--force",
        "--root",
        dir,
      ],
      { root: dir },
    );
    const forced = readFileSync(draftPath, "utf8");
    assert.match(forced, /#12/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--changelog inserts with AUTO markers and stays idempotent", () => {
  const dir = initFixtureRepo();
  try {
    const version = "v1.0.0-beta.5";
    const releasePath = join(dir, "docs", "releases", `${version}.md`);
    writeFileSync(
      releasePath,
      `# Okkey ${version}

Intro text.

### Highlights

- Highlight one.

## Features

**Web**
- Feature one ([#1](https://github.com/okkeyapp/okkey/pull/1))

## Fixes

_None in this range._

## Security

_None in this range._

## Under the hood

- Chore one ([#2](https://github.com/okkeyapp/okkey/pull/2))

## Install

\`\`\`bash
echo install
\`\`\`

## Upgrade

\`\`\`bash
echo upgrade
\`\`\`

## Docs

- [Install](https://example.com)

**Full Changelog**: https://github.com/okkeyapp/okkey/compare/v1.0.0-beta.4...${version}
`,
      "utf8",
    );

    run(
      ["node", scriptPath, "--version", "1.0.0-beta.5", "--changelog", "--root", dir],
      { root: dir },
    );
    const once = readFileSync(join(dir, "CHANGELOG.md"), "utf8");
    assert.match(once, /AUTO:BEGIN:v1\.0\.0-beta\.5/);
    assert.match(once, /### Highlights/);
    assert.match(once, /## Under the hood/);
    assert.doesNotMatch(once, /## Install/);
    assert.doesNotMatch(once, /## Upgrade/);
    assert.doesNotMatch(once, /Full Changelog/);

    run(
      ["node", scriptPath, "--version", "1.0.0-beta.5", "--changelog", "--root", dir],
      { root: dir },
    );
    const twice = readFileSync(join(dir, "CHANGELOG.md"), "utf8");
    assert.equal(
      twice.split("AUTO:BEGIN:v1.0.0-beta.5").length - 1,
      1,
      "changelog sync must stay idempotent",
    );
    assert.equal(twice.split(`## ${version}`).length - 1, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--changelog errors when an unmarked version section already exists", () => {
  const dir = initFixtureRepo();
  try {
    writeFileSync(
      join(dir, "CHANGELOG.md"),
      `# Changelog

## v1.0.0-beta.5

- Hand-written section without markers.
`,
      "utf8",
    );
    writeFileSync(
      join(dir, "docs", "releases", "v1.0.0-beta.5.md"),
      `# Okkey v1.0.0-beta.5

### Highlights

- Something.

## Features

- Feat

## Fixes

- Fix

## Security

- Sec

## Under the hood

- Hood

## Install

skip
`,
      "utf8",
    );

    assert.throws(
      () =>
        run(
          [
            "node",
            scriptPath,
            "--version",
            "1.0.0-beta.5",
            "--changelog",
            "--root",
            dir,
          ],
          { root: dir },
        ),
      /unmarked/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractChangelogBody and upsertChangelogSection unit checks", () => {
  const body = extractChangelogBody(`# Okkey v9

### Highlights

- H

## Features

- F

## Install

nope
`);
  assert.match(body, /Highlights/);
  assert.match(body, /Features/);
  assert.doesNotMatch(body, /Install/);

  const withMarkers = upsertChangelogSection({
    changelog: `# Changelog\n\n`,
    versionDisplay: "v9.0.0",
    sectionBody: body,
  });
  assert.match(withMarkers, /AUTO:BEGIN:v9\.0\.0/);
  const again = upsertChangelogSection({
    changelog: withMarkers,
    versionDisplay: "v9.0.0",
    sectionBody: `${body}\n\n- Extra`,
  });
  assert.equal(again.split("AUTO:BEGIN:v9.0.0").length - 1, 1);
  assert.match(again, /Extra/);
});

test("CLI entry refuses missing --from outside --changelog", () => {
  const result = spawnSync(
    process.execPath,
    [scriptPath, "--version", "1.0.0-beta.9"],
    { cwd: root, encoding: "utf8" },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--from is required/);
});

test("draft upgrade section includes migration fields from migration-info", () => {
  const dir = initFixtureRepo();
  try {
    commitFile(
      dir,
      "services/api/src/upgrade-note.ts",
      "note\n",
      "fix: document upgrade path (#77)",
    );
    writeFileSync(
      join(dir, "services", "api", "migrations", "0003_newer.sql"),
      "-- newer\n",
    );
    writeFileSync(
      join(dir, "services", "api", "test", "fixtures", "previous-release-migrations.json"),
      `${JSON.stringify({
        releaseTag: "v1.0.0-beta.4",
        migrations: [{ filename: "0002_followup.sql", sha256: "x" }],
      })}\n`,
    );

    const result = run(
      [
        "node",
        scriptPath,
        "--from",
        "v1.0.0-beta.1",
        "--to",
        "HEAD",
        "--version",
        "1.0.0-beta.5",
        "--root",
        dir,
      ],
      { root: dir },
    );
    assert.equal(result.mode, "draft");
    const body = readFileSync(
      join(dir, "docs", "releases", "v1.0.0-beta.5.md"),
      "utf8",
    );
    assert.match(body, /## Upgrade\n\n- Last migration: `0003_newer\.sql`/);
    assert.match(
      body,
      /Minimum version you can upgrade from: `1\.0\.0-beta\.4`/,
    );
    assert.match(body, /DB rollback: no\n\n```bash/);
    assert.deepEqual(result.migrationInfo, {
      lastMigration: "0003_newer.sql",
      minimumUpgradeFrom: "1.0.0-beta.4",
      dbRollback: false,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
