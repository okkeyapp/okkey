#!/usr/bin/env bash
# Guard: OKKEY_SALES_EMAIL is resolved before any install file rewrite.
# Run: bash deploy/docker/install-sales-email-order.test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
INSTALL_SH="${ROOT}/install.sh"

# --- Structural: resolve before first fetch_file in the main body ---
# (Helpers may mention fetch_file earlier; compare line numbers of the calls.)
resolve_line="$(grep -n -E '^resolve_sales_email$' "${INSTALL_SH}" | head -1 | cut -d: -f1)"
fetch_line="$(grep -n -F 'fetch_file "$COMPOSE_FILE_NAME"' "${INSTALL_SH}" | head -1 | cut -d: -f1)"
[[ -n "${resolve_line}" && -n "${fetch_line}" ]] || {
  echo "FAIL: could not locate resolve_sales_email / fetch_file compose call" >&2
  exit 1
}
[[ "${resolve_line}" -lt "${fetch_line}" ]] || {
  echo "FAIL: resolve_sales_email (line ${resolve_line}) must run before fetch_file compose (line ${fetch_line})" >&2
  exit 1
}

# --- Functional ---
WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/okkey-upgrade-sales.XXXXXX")"
cleanup() { rm -rf "${WORKDIR}"; }
trap cleanup EXIT

FAKEBIN="${WORKDIR}/bin"
mkdir -p "${FAKEBIN}"
cat > "${FAKEBIN}/docker" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${DOCKER_LOG}"
if [[ "${1:-}" == "compose" ]]; then
  for arg in "$@"; do
    case "${arg}" in
      version)
        echo "Docker Compose version 2.0.0"
        exit 0
        ;;
      pull|up|down)
        exit 0
        ;;
      ps)
        echo "cid-api"
        exit 0
        ;;
    esac
  done
fi
if [[ "${1:-}" == "volume" && "${2:-}" == "inspect" ]]; then
  exit 1
fi
if [[ "${1:-}" == "image" && "${2:-}" == "inspect" ]]; then
  ref="${*: -1}"
  name="${ref}"
  if [[ "${ref}" == *:* && "${ref##*:}" != */* ]]; then
    name="${ref%:*}"
  fi
  printf '%s@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n' "${name}"
  exit 0
fi
if [[ "${1:-}" == "inspect" ]]; then
  echo "healthy"
  exit 0
fi
echo "unexpected docker invocation: $*" >&2
exit 99
EOF
chmod +x "${FAKEBIN}/docker"

cat > "${FAKEBIN}/cosign" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "${FAKEBIN}/cosign"

run_upgrade() {
  local install_dir="$1"
  shift
  local docker_log="$1"
  shift
  : > "${docker_log}"
  set +e
  if command -v setsid >/dev/null 2>&1; then
    RUN_OUT="$(
      setsid env -i \
        PATH="${FAKEBIN}:/usr/bin:/bin" \
        HOME="${HOME}" \
        TMPDIR="${TMPDIR:-/tmp}" \
        DOCKER_LOG="${docker_log}" \
        OKKEY_INSTALL_DIR="${install_dir}" \
        "$@" \
        bash "${INSTALL_SH}" </dev/null 2>&1
    )"
  else
    RUN_OUT="$(
      env -i \
        PATH="${FAKEBIN}:/usr/bin:/bin" \
        HOME="${HOME}" \
        TMPDIR="${TMPDIR:-/tmp}" \
        DOCKER_LOG="${docker_log}" \
        OKKEY_INSTALL_DIR="${install_dir}" \
        "$@" \
        bash "${INSTALL_SH}" </dev/null 2>&1
    )"
  fi
  RUN_RC=$?
  set -e
}

# --- Non-interactive upgrade without address uses the default and does not prompt ---
INSTALL_DIR="${WORKDIR}/okkey-default"
mkdir -p "${INSTALL_DIR}"
printf '# sentinel-compose-v1\nservices: {}\n' > "${INSTALL_DIR}/docker-compose.prod.yml"
printf 'JWT_SECRET=old\nPOSTGRES_PASSWORD=old\n' > "${INSTALL_DIR}/.env"

run_upgrade "${INSTALL_DIR}" "${WORKDIR}/docker-default.log"

[[ "${RUN_RC}" -eq 0 ]] || {
  echo "FAIL: non-interactive upgrade without sales email should succeed with the default address" >&2
  echo "${RUN_OUT}" >&2
  exit 1
}
printf '%s\n' "${RUN_OUT}" | grep -Fq 'OKKEY_SALES_EMAIL is required' && {
  echo "FAIL: installer must not fail for a missing sales email" >&2
  echo "${RUN_OUT}" >&2
  exit 1
}
printf '%s\n' "${RUN_OUT}" | grep -Fq 'OKKEY_SALES_EMAIL:' && {
  echo "FAIL: installer must not prompt for OKKEY_SALES_EMAIL" >&2
  echo "${RUN_OUT}" >&2
  exit 1
}
printf '%s\n' "${RUN_OUT}" | grep -Fq '==> OKKEY_SALES_EMAIL=hello@okkey.io' || {
  echo "FAIL: installer must use the default address hello@okkey.io" >&2
  echo "${RUN_OUT}" >&2
  exit 1
}
grep -Eq '^OKKEY_SALES_EMAIL=hello@okkey.io$' "${INSTALL_DIR}/.env" || {
  echo "FAIL: default sales email was not written to .env" >&2
  cat "${INSTALL_DIR}/.env" >&2
  exit 1
}

# --- Invalid supplied address still fails before rewriting an existing install ---
INSTALL_DIR="${WORKDIR}/okkey-invalid"
mkdir -p "${INSTALL_DIR}"
printf '# sentinel-compose-v1\nservices: {}\n' > "${INSTALL_DIR}/docker-compose.prod.yml"
printf 'JWT_SECRET=old\nPOSTGRES_PASSWORD=old\nOKKEY_SALES_EMAIL=sales@example.com\n' > "${INSTALL_DIR}/.env"
before_compose="$(cksum "${INSTALL_DIR}/docker-compose.prod.yml")"
before_env="$(cksum "${INSTALL_DIR}/.env")"

run_upgrade "${INSTALL_DIR}" "${WORKDIR}/docker-invalid.log" OKKEY_SALES_EMAIL='not-an-email'

[[ "${RUN_RC}" -ne 0 ]] || {
  echo "FAIL: expected non-zero exit for an invalid supplied sales email" >&2
  echo "${RUN_OUT}" >&2
  exit 1
}
printf '%s\n' "${RUN_OUT}" | grep -Fq 'OKKEY_SALES_EMAIL is invalid:' || {
  echo "FAIL: expected invalid sales-email error" >&2
  echo "${RUN_OUT}" >&2
  exit 1
}
printf '%s\n' "$(cat "${WORKDIR}/docker-invalid.log")" | grep -Fq 'unexpected docker invocation' && {
  echo "FAIL: installer reached docker beyond version check" >&2
  echo "${RUN_OUT}" >&2
  exit 1
}

after_compose="$(cksum "${INSTALL_DIR}/docker-compose.prod.yml")"
after_env="$(cksum "${INSTALL_DIR}/.env")"
[[ "${before_compose}" == "${after_compose}" ]] || {
  echo "FAIL: docker-compose.prod.yml changed on failed upgrade" >&2
  echo "before=${before_compose}" >&2
  echo "after=${after_compose}" >&2
  exit 1
}
[[ "${before_env}" == "${after_env}" ]] || {
  echo "FAIL: .env changed on failed upgrade" >&2
  echo "before=${before_env}" >&2
  echo "after=${after_env}" >&2
  exit 1
}

echo "OK: sales-email order (structural + default address + invalid address untouched)"
