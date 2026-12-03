/**
 * Read-only GitHub helpers for release preparation.
 * Uses GITHUB_TOKEN / GH_TOKEN from the environment; never logs the token.
 */

/**
 * @returns {string | null}
 */
export function readGithubToken() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  return token.trim() ? token.trim() : null;
}

/**
 * @param {string} [remoteUrl]
 * @returns {{ owner: string, repo: string }}
 */
export function parseRepoFromRemote(remoteUrl = "") {
  const raw =
    remoteUrl ||
    process.env.GITHUB_REPOSITORY ||
    process.env.GITHUB_REPO ||
    "okkeyapp/okkey";

  // SSH: git@github.com:owner/repo.git
  const ssh = raw.match(/^git@github\.com:([^/]+)\/([^/.]+?)(?:\.git)?$/);
  if (ssh) return { owner: ssh[1], repo: ssh[2] };

  // HTTPS (or any URL with a github.com host). Use URL parsing so a substring
  // like evil.com/github.com/... cannot spoof the host.
  try {
    const asUrl = raw.includes("://") ? raw : `https://${raw}`;
    const parsed = new URL(asUrl);
    if (parsed.hostname === "github.com" || parsed.hostname === "www.github.com") {
      const parts = parsed.pathname.replace(/^\/+/, "").split("/");
      if (parts.length >= 2 && parts[0] && parts[1]) {
        return { owner: parts[0], repo: parts[1].replace(/\.git$/, "") };
      }
    }
  } catch {
    /* fall through */
  }

  // owner/repo shorthand (GITHUB_REPOSITORY)
  if (/^[^/]+\/[^/]+$/.test(raw.trim())) {
    const [owner, repo] = raw.trim().split("/");
    return { owner, repo: repo.replace(/\.git$/, "") };
  }

  return { owner: "okkeyapp", repo: "okkey" };
}

/**
 * @param {string} path
 * @param {{ token?: string | null, accept?: string }} [opts]
 */
export async function githubApi(path, opts = {}) {
  const token = opts.token !== undefined ? opts.token : readGithubToken();
  const headers = {
    Accept: opts.accept || "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "okkey-release-prepare",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const url = path.startsWith("http") ? path : `https://api.github.com${path}`;
  const res = await fetch(url, { headers });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  if (!res.ok) {
    const msg =
      body && typeof body === "object" && "message" in body
        ? String(body.message)
        : `HTTP ${res.status}`;
    const err = new Error(`GitHub API ${res.status}: ${msg}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

/**
 * Collect check-run conclusions for a commit SHA.
 * Skipped checks are ignored. Any non-success completed check is a failure.
 * @param {{ owner: string, repo: string, sha: string, token?: string | null, fetchImpl?: typeof githubApi }} args
 */
export async function collectCiStatus(args) {
  const fetchImpl = args.fetchImpl || githubApi;
  const link = `https://github.com/${args.owner}/${args.repo}/commit/${args.sha}/checks`;
  try {
    /** @type {Array<{ name: string, status: string, conclusion: string | null, html_url: string | null, id: number | null }>} */
    const runs = [];
    let page = 1;
    for (;;) {
      const data = await fetchImpl(
        `/repos/${args.owner}/${args.repo}/commits/${args.sha}/check-runs?per_page=100&page=${page}`,
        { token: args.token },
      );
      const batch = Array.isArray(data?.check_runs) ? data.check_runs : [];
      for (const run of batch) {
        runs.push({
          name: String(run.name || ""),
          status: String(run.status || ""),
          conclusion: run.conclusion == null ? null : String(run.conclusion),
          html_url: run.html_url == null ? null : String(run.html_url),
          id: typeof run.id === "number" ? run.id : null,
        });
      }
      if (batch.length < 100) break;
      page += 1;
      if (page > 20) break;
    }

    if (runs.length === 0) {
      return {
        status: /** @type {const} */ ("no data yet"),
        link,
        detail: "No check runs returned for this SHA yet.",
        runs,
      };
    }

    const pending = runs.filter((r) => r.status !== "completed");
    const completed = runs.filter((r) => r.status === "completed");
    const relevant = completed.filter(
      (r) => r.conclusion !== "skipped" && r.conclusion !== "neutral",
    );
    const failed = relevant.filter((r) => r.conclusion !== "success");

    if (pending.length > 0) {
      return {
        status: /** @type {const} */ ("no data yet"),
        link,
        detail: `${pending.length} check(s) still running; ${failed.length} failed so far.`,
        runs,
      };
    }
    if (failed.length > 0) {
      return {
        status: /** @type {const} */ ("FAIL"),
        link,
        detail: `Failed: ${failed.map((f) => f.name).join(", ")}`,
        runs,
      };
    }
    return {
      status: /** @type {const} */ ("PASS"),
      link,
      detail: `All ${relevant.length} completed required-style checks succeeded (${completed.length} total completed).`,
      runs,
    };
  } catch (error) {
    return {
      status: /** @type {const} */ ("no data yet"),
      link,
      detail: `Could not read checks: ${error instanceof Error ? error.message : String(error)}`,
      runs: [],
    };
  }
}

/**
 * Merged PR titles between two refs (exclusive start, inclusive end via search).
 * @param {{ owner: string, repo: string, fromRef: string, toSha: string, token?: string | null, fetchImpl?: typeof githubApi }} args
 */
export async function listMergedPrTitles(args) {
  const fetchImpl = args.fetchImpl || githubApi;
  try {
    const q = encodeURIComponent(
      `repo:${args.owner}/${args.repo} is:pr is:merged base:dev`,
    );
    // Prefer compare API commits, then map to associated PRs when possible.
    const compare = await fetchImpl(
      `/repos/${args.owner}/${args.repo}/compare/${encodeURIComponent(args.fromRef)}...${encodeURIComponent(args.toSha)}`,
      { token: args.token },
    );
    const commits = Array.isArray(compare?.commits) ? compare.commits : [];
    const titles = [];
    const seen = new Set();
    for (const c of commits) {
      const sha = c.sha;
      try {
        const prs = await fetchImpl(
          `/repos/${args.owner}/${args.repo}/commits/${sha}/pulls`,
          {
            token: args.token,
            accept: "application/vnd.github.groot-preview+json",
          },
        );
        if (Array.isArray(prs)) {
          for (const pr of prs) {
            const title = String(pr.title || "").trim();
            const key = pr.number || title;
            if (title && !seen.has(key)) {
              seen.add(key);
              titles.push(title);
            }
          }
        }
      } catch {
        const subject = String(c.commit?.message || "")
          .split("\n")[0]
          .trim();
        if (subject && !seen.has(subject)) {
          seen.add(subject);
          titles.push(subject);
        }
      }
    }
    return { titles, commitCount: commits.length, queryHint: q };
  } catch (error) {
    return {
      titles: [],
      commitCount: 0,
      queryHint: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
