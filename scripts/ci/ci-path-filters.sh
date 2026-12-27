#!/usr/bin/env bash
# Decide which CI jobs a pull request needs, based on changed paths.
#
# Usage:
#   ci-path-filters.sh             Detect changed files for the current CI event and
#                                  print "<flag>=true|false" lines (for GITHUB_OUTPUT).
#   ci-path-filters.sh --classify  Read changed paths from stdin and print the flags.
#
# Fail-closed: any non-pull_request event, a git error or an empty diff enables
# every flag, so the full suite runs.
set -uo pipefail

FLAGS=(api clients web extension desktop packages crypto security e2e fuzz supply)
declare -A F=()
for f in "${FLAGS[@]}"; do F[$f]=false; done

on() { for f in "$@"; do F[$f]=true; done; }
all() { on "${FLAGS[@]}"; }
emit() {
  if [[ "${F[web]}" == "true" || "${F[extension]}" == "true" || "${F[desktop]}" == "true" || "${F[packages]}" == "true" ]]; then
    F[clients]=true
  fi
  for f in "${FLAGS[@]}"; do echo "$f=${F[$f]}"; done
}

classify_path() {
  local p="$1"
  # Manifests always feed the dependency checks as well.
  case "$p" in
    package.json|*/package.json|yarn.lock|*/yarn.lock|Cargo.toml|*/Cargo.toml|Cargo.lock|*/Cargo.lock) on supply ;;
  esac
  case "$p" in
    # CI definitions, CI helpers and root toolchain/config: run everything.
    .github/workflows/*|scripts/*) all ;;
    package.json|yarn.lock|.yarnrc*|.nvmrc|.node-version|rust-toolchain*|tsconfig*.json|Cargo.toml|Cargo.lock|docker-compose.yml) all ;;
    # Documentation and repository metadata: nothing to test.
    docs/*|*.md|LICENSE*|NOTICE|CHANGELOG*|.github/ISSUE_TEMPLATE/*|.github/dependabot.yml|skills-lock.json) ;;
    # Crypto core feeds every client, the API, fuzzing and provenance checks.
    rust/*|packages/crypto/*) all ;;
    # UI and import packages are only consumed by web/packages, not API or crypto.
    packages/ui/*|packages/vault-ui/*|packages/import/*) on web packages e2e ;;
    # i18n locales are used by web, extension, packages and API emails.
    packages/i18n/*) on api web extension packages e2e ;;
    # Other shared packages (types, api, vault, id, email-templates).
    packages/*) on api web extension desktop packages crypto security e2e ;;
    services/*) on api security e2e ;;
    apps/web/*) on web e2e ;;
    apps/extension/*) on extension e2e ;;
    apps/desktop/*) on desktop ;;
    apps/mobile/*) ;;
    e2e/*) on e2e ;;
    deploy/*) on supply ;;
    # Unknown location: fail closed.
    *) all ;;
  esac
}

classify_stdin() {
  local n=0 p
  while IFS= read -r p || [[ -n "$p" ]]; do
    [[ -z "$p" ]] && continue
    n=$((n + 1))
    classify_path "$p"
  done
  if [[ "$n" -eq 0 ]]; then
    echo "::notice::Empty change list; running everything (fail-closed)" >&2
    all
  fi
}

if [[ "${1:-}" == "--classify" ]]; then
  classify_stdin
  emit
  exit 0
fi

EVENT_NAME="${EVENT_NAME:-${GITHUB_EVENT_NAME:-}}"
BASE_SHA="${BASE_SHA:-}"
BASE_REF="${BASE_REF:-${GITHUB_BASE_REF:-}}"

if [[ "$EVENT_NAME" != "pull_request" ]]; then
  echo "::notice::Event '$EVENT_NAME' is not pull_request; running everything" >&2
  all
  emit
  exit 0
fi

changed=""
ok=0
if [[ -n "$BASE_SHA" ]]; then
  if ! git cat-file -e "${BASE_SHA}^{commit}" 2>/dev/null; then
    git fetch --no-tags --quiet origin "$BASE_SHA" 2>/dev/null \
      || { [[ -n "$BASE_REF" ]] && git fetch --no-tags --quiet origin "$BASE_REF" 2>/dev/null; } || true
  fi
  if changed="$(git diff --name-only "${BASE_SHA}...HEAD" 2>/dev/null)"; then ok=1; fi
fi
if [[ "$ok" -eq 0 && -n "$BASE_REF" ]]; then
  git fetch --no-tags --quiet origin "+refs/heads/${BASE_REF}:refs/remotes/origin/${BASE_REF}" 2>/dev/null || true
  if changed="$(git diff --name-only "origin/${BASE_REF}...HEAD" 2>/dev/null)"; then ok=1; fi
fi

if [[ "$ok" -eq 0 ]]; then
  echo "::warning::Could not compute changed files; running everything (fail-closed)" >&2
  all
else
  echo "Changed files:" >&2
  printf '%s\n' "$changed" | sed 's/^/  /' >&2
  classify_stdin <<<"$changed"
fi
emit
