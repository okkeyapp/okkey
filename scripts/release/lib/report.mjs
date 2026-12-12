/**
 * Release-prep checklist report helpers (status aggregation + Markdown/JSON).
 * An item without a link is never treated as done.
 */

/** @typedef {"PASS" | "FAIL" | "no data yet"} CheckStatus */

/**
 * @typedef {object} ChecklistItem
 * @property {string} id
 * @property {string} title
 * @property {CheckStatus} status
 * @property {string | null} link
 * @property {string} [detail]
 * @property {boolean} [blocking]
 * @property {boolean} [manual]
 */

/**
 * @param {ChecklistItem} item
 * @returns {boolean}
 */
export function isItemDone(item) {
  if (!item.link) return false;
  return item.status === "PASS";
}

/**
 * Manual / unchecked rows are never done without a link.
 * @param {ChecklistItem} item
 * @returns {boolean}
 */
export function isManualItemComplete(item) {
  if (!item.link || item.link === "no link yet") return false;
  return item.status === "PASS";
}

/**
 * Aggregate checklist: any blocking FAIL → overall fail.
 * Missing links keep manual items incomplete even if someone marks PASS.
 * @param {ChecklistItem[]} items
 * @returns {{ ok: boolean, failed: ChecklistItem[], incompleteManual: ChecklistItem[] }}
 */
export function aggregateChecklist(items) {
  const failed = [];
  const incompleteManual = [];
  for (const item of items) {
    const blocking = item.blocking !== false && !item.manual;
    if (item.manual) {
      if (!isManualItemComplete(item)) incompleteManual.push(item);
      continue;
    }
    if (blocking && item.status === "FAIL") failed.push(item);
  }
  return { ok: failed.length === 0, failed, incompleteManual };
}

/**
 * @param {string} expected
 * @param {string} actual
 * @returns {{ ok: boolean, expected: string, actual: string }}
 */
export function checkVersionMatch(expected, actual) {
  const want = String(expected || "").replace(/^v/, "");
  const got = String(actual || "").replace(/^v/, "");
  return { ok: want.length > 0 && want === got, expected: want, actual: got };
}

/**
 * @param {ChecklistItem} item
 * @returns {string}
 */
function statusLabel(item) {
  if (item.manual) {
    return isManualItemComplete(item) ? "[x]" : "[ ]";
  }
  return item.status;
}

/**
 * @param {object} report
 * @param {string} report.version
 * @param {string} report.candidateRef
 * @param {string} report.candidateSha
 * @param {string | null} report.previousTag
 * @param {string} report.generatedAt
 * @param {ChecklistItem[]} report.items
 * @param {string} [report.releaseNotesDraft]
 * @param {object} [report.extra]
 * @returns {string}
 */
export function renderMarkdownReport(report) {
  const lines = [];
  lines.push(`# Release preparation report: ${report.version}`);
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Candidate ref: \`${report.candidateRef}\``);
  lines.push(`Candidate SHA: \`${report.candidateSha}\``);
  lines.push(`Previous tag: \`${report.previousTag ?? "(none)"}\``);
  lines.push("");
  lines.push(
    "> This report **does not** create a git tag, GitHub Release, or move any image tag (including `:latest`). Tagging and publishing stay a manual step.",
  );
  lines.push("");
  lines.push("## Checklist");
  lines.push("");
  lines.push("| Status | Item | Link | Detail |");
  lines.push("|--------|------|------|--------|");
  for (const item of report.items) {
    const link = item.link ? item.link : "no link yet";
    // Escape backslashes first, then pipes, so "\|" cannot break the table.
    const detail = (item.detail || "")
      .replace(/\\/g, "\\\\")
      .replace(/\|/g, "\\|")
      .replace(/\r?\n/g, " ");
    lines.push(
      `| ${statusLabel(item)} | ${item.title} | ${link} | ${detail} |`,
    );
  }
  lines.push("");
  const agg = aggregateChecklist(report.items);
  lines.push("## Summary");
  lines.push("");
  lines.push(
    agg.ok
      ? "Blocking automated checks: **PASS** (or no FAIL)."
      : `Blocking automated checks: **FAIL** (${agg.failed.map((i) => i.id).join(", ")}).`,
  );
  if (agg.incompleteManual.length > 0) {
    lines.push(
      `Manual QA still open (no link ⇒ not done): ${agg.incompleteManual.map((i) => i.id).join(", ")}.`,
    );
  }
  lines.push("");
  if (report.releaseNotesDraft) {
    lines.push("## Release notes draft (DRAFT — edit before publish)");
    lines.push("");
    lines.push("<!-- DRAFT: human must edit; do not publish as-is -->");
    lines.push("");
    lines.push(report.releaseNotesDraft.trim());
    lines.push("");
  }
  if (report.extra && Object.keys(report.extra).length > 0) {
    lines.push("## Extra");
    lines.push("");
    lines.push("```json");
    lines.push(JSON.stringify(report.extra, null, 2));
    lines.push("```");
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * @param {object} report
 * @returns {string}
 */
export function renderJsonReport(report) {
  const agg = aggregateChecklist(report.items);
  return `${JSON.stringify(
    {
      ...report,
      summary: {
        ok: agg.ok,
        failedIds: agg.failed.map((i) => i.id),
        incompleteManualIds: agg.incompleteManual.map((i) => i.id),
      },
    },
    null,
    2,
  )}\n`;
}
