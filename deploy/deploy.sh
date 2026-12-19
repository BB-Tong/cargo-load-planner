#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${APP_DIR}/.env"
ENV_EXAMPLE="${APP_DIR}/.env.example"
COMPOSE_FILE="${APP_DIR}/docker-compose.yml"

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker command not found on this host." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Error: docker compose plugin is required." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Error: cannot access Docker daemon. Try running with sudo or check docker service." >&2
  exit 1
fi

gen_hex() {
  local bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c "$((bytes * 2))"
  fi
}

read_env_var() {
  local key="$1"
  local fallback="${2:-}"
  local val
  val="$(grep -E "^${key}=" "${ENV_FILE}" | tail -n 1 | cut -d '=' -f2- || true)"
  if [[ "${val}" =~ ^\".*\"$ ]] || [[ "${val}" =~ ^\'.*\'$ ]]; then
    val="${val:1:${#val}-2}"
  fi
  if [[ -z "${val}" ]]; then
    echo "${fallback}"
  else
    echo "${val}"
  fi
}

is_placeholder_secret() {
  local val="$1"
  if [[ -z "${val}" ]]; then
    return 0
  fi
  if [[ "${val}" =~ (replace[-_]?with|change[-_]?me|dev-only-jwt-secret) ]] || [[ "${val}" == "Admin@123456" ]]; then
    return 0
  fi
  return 1
}

to_lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

normalize_host() {
  local h="$1"
  case "$(to_lower "${h}")" in
    https://*) h="${h#*://}" ;;
    http://*) h="${h#*://}" ;;
  esac
  h="${h%%/*}"
  if [[ "${h}" == \[*\]* ]]; then
    # Bracketed IPv6 literal with optional :port, e.g. [2001:db8::1]:8443
    h="${h#\[}"
    h="${h%%\]*}"
  elif [[ "${h}" != *:*:* ]] && [[ "${h}" == *:* ]]; then
    # Strip :port from hostnames / IPv4 literals, keep bare IPv6 literals intact.
    h="${h%:*}"
  fi
  printf '%s' "${h}"
}

is_ip_literal() {
  local host="$1"
  if [[ "${host}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
    return 0
  fi
  if [[ "${host}" == *:* ]]; then
    return 0
  fi
  return 1
}

# Expand an IPv6 literal into 8 zero-padded hex groups so that different
# spellings (e.g. "::1" and the SAN form "0:0:0:0:0:0:0:1") compare equal.
# Non-IPv6 or malformed input is returned lowercased/unchanged.
ipv6_canonical() {
  local ip a b c d l r g out k missing has_compress
  local -a lg=()
  local -a rg=()
  ip="$(to_lower "$1")"
  ip="${ip#\[}"
  ip="${ip%\]}"
  case "${ip}" in
    *:*) ;;
    *) printf '%s' "${ip}"; return 0 ;;
  esac
  if [[ "${ip}" == *[!0-9a-f:.]* ]]; then
    printf '%s' "${ip}"
    return 0
  fi
  if [[ "${ip}" == *.* ]]; then
    IFS=. read -r a b c d <<< "${ip##*:}"
    if [[ ! "${a}" =~ ^[0-9]{1,3}$ || ! "${b}" =~ ^[0-9]{1,3}$ || ! "${c}" =~ ^[0-9]{1,3}$ || ! "${d}" =~ ^[0-9]{1,3}$ ]]; then
      printf '%s' "${ip}"
      return 0
    fi
    a=$((10#${a})); b=$((10#${b})); c=$((10#${c})); d=$((10#${d}))
    if [[ ${a} -gt 255 || ${b} -gt 255 || ${c} -gt 255 || ${d} -gt 255 ]]; then
      printf '%s' "${ip}"
      return 0
    fi
    ip="${ip%:*}:$(printf '%x:%x' "$((a * 256 + b))" "$((c * 256 + d))")"
  fi
  has_compress=0
  l=""
  r=""
  if [[ "${ip}" == *::* ]]; then
    has_compress=1
    l="${ip%%::*}"
    r="${ip#*::}"
    if [[ "${l}" == *::* || "${r}" == *::* ]]; then
      printf '%s' "${ip}"
      return 0
    fi
  else
    l="${ip}"
  fi
  if [[ -n "${l}" ]]; then
    IFS=: read -r -a lg <<< "${l}"
  fi
  if [[ -n "${r}" ]]; then
    IFS=: read -r -a rg <<< "${r}"
  fi
  local n=$(( ${#lg[@]} + ${#rg[@]} ))
  if [[ ${has_compress} -eq 0 && ${n} -ne 8 ]]; then
    printf '%s' "${ip}"
    return 0
  fi
  if [[ ${has_compress} -eq 1 && ${n} -gt 7 ]]; then
    printf '%s' "${ip}"
    return 0
  fi
  missing=$(( 8 - n ))
  out=""
  for ((k = 0; k < ${#lg[@]}; k++)); do
    g="${lg[$k]}"
    if [[ ! "${g}" =~ ^[0-9a-f]{1,4}$ ]]; then
      printf '%s' "${ip}"
      return 0
    fi
    g="$(printf '%04x' "$((16#${g}))")"
    out="${out}${out:+:}${g}"
  done
  if [[ ${has_compress} -eq 1 ]]; then
    for ((k = 0; k < missing; k++)); do
      out="${out}${out:+:}0000"
    done
  fi
  for ((k = 0; k < ${#rg[@]}; k++)); do
    g="${rg[$k]}"
    if [[ ! "${g}" =~ ^[0-9a-f]{1,4}$ ]]; then
      printf '%s' "${ip}"
      return 0
    fi
    g="$(printf '%04x' "$((16#${g}))")"
    out="${out}${out:+:}${g}"
  done
  printf '%s' "${out}"
}

canonical_ip() {
  local ip
  ip="$(to_lower "$1")"
  if [[ "${ip}" == *:* ]]; then
    ipv6_canonical "${ip}"
  else
    printf '%s' "${ip}"
  fi
}

host_for_url() {
  local h="$1"
  if [[ "${h}" == *:* && "${h}" != \[*\] ]]; then
    printf '[%s]' "${h}"
  else
    printf '%s' "${h}"
  fi
}

cert_san_raw() {
  local cert="$1"
  local san
  san="$(openssl x509 -in "${cert}" -noout -ext subjectAltName 2>/dev/null || true)"
  if [[ -n "${san}" ]]; then
    printf '%s\n' "${san}"
    return 0
  fi
  # Fallback for OpenSSL/LibreSSL builds without `-ext`
  openssl x509 -in "${cert}" -noout -text 2>/dev/null \
    | awk '/X509v3 Subject Alternative Name/ { if (getline line > 0) print line; exit }'
}

list_cert_dns_names() {
  cert_san_raw "$1" | tr ',' '\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
    | grep -iE '^DNS:' | sed 's/^[^:]*:[[:space:]]*//' || true
}

list_cert_ip_addrs() {
  cert_san_raw "$1" | tr ',' '\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
    | grep -iE '^(IP Address|IP):' | sed 's/^[^:]*:[[:space:]]*//' || true
}

dns_pattern_matches() {
  local pattern
  local host
  pattern="$(to_lower "$1")"
  host="$(to_lower "$2")"
  pattern="${pattern%.}"
  host="${host%.}"
  if [[ "${pattern}" == "${host}" ]]; then
    return 0
  fi
  # Single-label wildcard match, e.g. DNS:*.example.com covers app.example.com
  if [[ "${pattern}" == "*."* ]]; then
    local suffix="${pattern#??}"
    local rest="${host#*.}"
    if [[ "${rest}" == "${suffix}" ]] && [[ "${host}" != "${rest}" ]]; then
      return 0
    fi
  fi
  return 1
}

cert_covers_host() {
  local cert="$1"
  local host="$2"
  local entry
  local host_cmp
  if is_ip_literal "${host}"; then
    host_cmp="$(canonical_ip "${host}")"
    while IFS= read -r entry; do
      [[ -z "${entry}" ]] && continue
      if [[ "$(canonical_ip "${entry}")" == "${host_cmp}" ]]; then
        return 0
      fi
    done < <(list_cert_ip_addrs "${cert}")
    return 1
  fi
  while IFS= read -r entry; do
    [[ -z "${entry}" ]] && continue
    if dns_pattern_matches "${entry}" "${host}"; then
      return 0
    fi
  done < <(list_cert_dns_names "${cert}")
  return 1
}

cert_is_self_signed() {
  local cert="$1"
  local subj_hash
  local iss_hash
  subj_hash="$(openssl x509 -in "${cert}" -noout -subject_hash 2>/dev/null || true)"
  iss_hash="$(openssl x509 -in "${cert}" -noout -issuer_hash 2>/dev/null || true)"
  [[ -n "${subj_hash}" && "${subj_hash}" == "${iss_hash}" ]]
}

if [[ ! -f "${ENV_FILE}" ]]; then
  if [[ ! -f "${ENV_EXAMPLE}" ]]; then
    echo "Error: ${ENV_EXAMPLE} not found." >&2
    exit 1
  fi
  cp "${ENV_EXAMPLE}" "${ENV_FILE}"

  GENERATED_JWT="$(gen_hex 24)"
  GENERATED_PG_ADMIN_PW="$(gen_hex 16)"
  GENERATED_PG_APP_PW="$(gen_hex 16)"
  GENERATED_ADMIN_PW="Sp26$(gen_hex 10)"

  TMP_ENV="${ENV_FILE}.tmp"
  sed \
    -e "s|^JWT_SECRET=.*|JWT_SECRET=${GENERATED_JWT}|" \
    -e "s|^POSTGRES_ADMIN_PASSWORD=.*|POSTGRES_ADMIN_PASSWORD=${GENERATED_PG_ADMIN_PW}|" \
    -e "s|^POSTGRES_APP_PASSWORD=.*|POSTGRES_APP_PASSWORD=${GENERATED_PG_APP_PW}|" \
    -e "s|^DEFAULT_ADMIN_PASSWORD=.*|DEFAULT_ADMIN_PASSWORD=${GENERATED_ADMIN_PW}|" \
    "${ENV_FILE}" > "${TMP_ENV}"
  mv "${TMP_ENV}" "${ENV_FILE}"
  chmod 600 "${ENV_FILE}"
  echo "Created ${ENV_FILE} from .env.example with generated random secrets."
  echo "Generated initial BIZ_ADMIN password written to ${ENV_FILE} (must be changed on first login)."
fi

# Validate required secrets in deploy/.env before launching production stack
JWT_SECRET_VAL="$(read_env_var JWT_SECRET)"
PG_ADMIN_PW_VAL="$(read_env_var POSTGRES_ADMIN_PASSWORD)"
PG_APP_PW_VAL="$(read_env_var POSTGRES_APP_PASSWORD)"
ADMIN_PW_VAL="$(read_env_var DEFAULT_ADMIN_PASSWORD)"

for var_name in JWT_SECRET POSTGRES_ADMIN_PASSWORD POSTGRES_APP_PASSWORD DEFAULT_ADMIN_PASSWORD; do
  case "${var_name}" in
    JWT_SECRET) var_val="${JWT_SECRET_VAL}" ;;
    POSTGRES_ADMIN_PASSWORD) var_val="${PG_ADMIN_PW_VAL}" ;;
    POSTGRES_APP_PASSWORD) var_val="${PG_APP_PW_VAL}" ;;
    DEFAULT_ADMIN_PASSWORD) var_val="${ADMIN_PW_VAL}" ;;
  esac
  if is_placeholder_secret "${var_val}"; then
    echo "Error: ${var_name} in ${ENV_FILE} is empty or still uses a placeholder/default value." >&2
    exit 1
  fi
done

if [[ "${#JWT_SECRET_VAL}" -lt 32 ]]; then
  echo "Error: JWT_SECRET in ${ENV_FILE} must be at least 32 characters." >&2
  exit 1
fi

if [[ "${#ADMIN_PW_VAL}" -lt 8 ]]; then
  echo "Error: DEFAULT_ADMIN_PASSWORD in ${ENV_FILE} must be at least 8 characters." >&2
  exit 1
fi

WEB_HTTPS_PORT="$(read_env_var WEB_HTTPS_PORT 8443)"
WEB_HTTP_PORT="$(read_env_var WEB_HTTP_PORT 8080)"
TLS_CERT_DIR_RAW="$(read_env_var TLS_CERT_DIR "${APP_DIR}/certs")"
COOKIE_SECURE_VAL="$(read_env_var COOKIE_SECURE true)"
DEFAULT_ADMIN_USERNAME="$(read_env_var DEFAULT_ADMIN_USERNAME admin)"
POSTGRES_ADMIN_USER="$(read_env_var POSTGRES_ADMIN_USER smartpack_admin)"
POSTGRES_APP_USER="$(read_env_var POSTGRES_APP_USER smartpack_app)"
POSTGRES_DB="$(read_env_var POSTGRES_DB smartpack)"

if [[ "${POSTGRES_APP_USER}" == "${POSTGRES_ADMIN_USER}" ]]; then
  echo "Error: POSTGRES_APP_USER (${POSTGRES_APP_USER}) must differ from POSTGRES_ADMIN_USER." >&2
  exit 1
fi

if [[ "${COOKIE_SECURE_VAL}" == "false" ]] || [[ "${COOKIE_SECURE_VAL}" == "0" ]]; then
  echo "Error: Production deployment requires COOKIE_SECURE=true over HTTPS." >&2
  exit 1
fi

if [[ "${TLS_CERT_DIR_RAW}" = /* ]]; then
  TLS_CERT_HOST_DIR="${TLS_CERT_DIR_RAW}"
else
  TLS_CERT_HOST_DIR="${APP_DIR}/${TLS_CERT_DIR_RAW#./}"
fi

# --- Access host & certificate SAN policy (P1-4) ---------------------------
# PUBLIC_HOST is the hostname or IP users actually type in the browser. It can
# be provided via the shell environment or deploy/.env. When unset, fall back to
# the first address reported by `hostname -I`; only if that is unavailable fall
# back to `localhost` and run in an explicit loopback-only acceptance mode (a
# warning is printed and remote clients will see a certificate mismatch).
PUBLIC_HOST_RAW="${PUBLIC_HOST:-}"
if [[ -z "${PUBLIC_HOST_RAW}" ]]; then
  PUBLIC_HOST_RAW="$(read_env_var PUBLIC_HOST "")"
fi
if [[ -n "${PUBLIC_HOST_RAW}" ]]; then
  PUBLIC_HOST="$(normalize_host "${PUBLIC_HOST_RAW}")"
  HOST_SOURCE="PUBLIC_HOST (environment or ${ENV_FILE})"
else
  DETECTED_HOST="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  if [[ -n "${DETECTED_HOST}" ]]; then
    PUBLIC_HOST="$(normalize_host "${DETECTED_HOST}")"
    HOST_SOURCE="hostname -I auto-detection"
  else
    PUBLIC_HOST="localhost"
    HOST_SOURCE="loopback fallback (PUBLIC_HOST unset and hostname -I unavailable)"
  fi
fi
if [[ -z "${PUBLIC_HOST}" ]]; then
  PUBLIC_HOST="localhost"
  HOST_SOURCE="loopback fallback (PUBLIC_HOST resolved empty)"
fi

LOOPBACK_ONLY=0
case "$(to_lower "${PUBLIC_HOST}")" in
  localhost|127.0.0.1|::1) LOOPBACK_ONLY=1 ;;
esac

CERT_FILE="${TLS_CERT_HOST_DIR}/tls.crt"
KEY_FILE="${TLS_CERT_HOST_DIR}/tls.key"

if [[ ! -f "${CERT_FILE}" ]] || [[ ! -f "${KEY_FILE}" ]]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "Error: TLS certificate files missing in ${TLS_CERT_HOST_DIR} and openssl is unavailable." >&2
    exit 1
  fi
  mkdir -p "${TLS_CERT_HOST_DIR}"
  CERT_SAN="DNS:localhost,IP:127.0.0.1"
  # Loopback hosts localhost / 127.0.0.1 are already in the default SAN; add
  # IPv6 loopback ::1 (or any non-loopback PUBLIC_HOST) so the SAN matches.
  if [[ "${LOOPBACK_ONLY}" -eq 0 ]] || [[ "${PUBLIC_HOST}" == "::1" ]]; then
    if is_ip_literal "${PUBLIC_HOST}"; then
      CERT_SAN="${CERT_SAN},IP:${PUBLIC_HOST}"
    else
      CERT_SAN="${CERT_SAN},DNS:${PUBLIC_HOST}"
    fi
  fi
  openssl req -x509 -nodes -newkey rsa:2048 -days 365 \
    -keyout "${KEY_FILE}" \
    -out "${CERT_FILE}" \
    -subj "/CN=smartpack.local" \
    -addext "subjectAltName=${CERT_SAN}" >/dev/null 2>&1
  chmod 600 "${KEY_FILE}"
  chmod 644 "${CERT_FILE}"
  echo "Generated self-signed TLS certificate in ${TLS_CERT_HOST_DIR} with SAN: ${CERT_SAN} (replace with CA-signed cert for public domains)."
fi

# Verify the certificate actually covers the access host before starting the stack.
if ! command -v openssl >/dev/null 2>&1; then
  echo "Error: openssl is required to verify the TLS certificate SAN for '${PUBLIC_HOST}'." >&2
  exit 1
fi

if [[ "${LOOPBACK_ONLY}" -eq 1 ]]; then
  echo "Warning: loopback-only acceptance mode — access host resolved to '${PUBLIC_HOST}' (${HOST_SOURCE})."
  echo "  Remote clients will fail TLS hostname verification. Set PUBLIC_HOST=<server-ip-or-domain> in ${ENV_FILE} before exposing the service."
fi

if ! cert_covers_host "${CERT_FILE}" "${PUBLIC_HOST}"; then
  echo "Error: ${CERT_FILE} subjectAltName does not cover the access host '${PUBLIC_HOST}' (source: ${HOST_SOURCE})." >&2
  echo "  Current certificate SAN entries:" >&2
  cert_san_raw "${CERT_FILE}" >&2
  echo "  Fix options:" >&2
  echo "    1) Install a certificate whose SAN contains '${PUBLIC_HOST}' (DNS:<name> or IP:<addr>)." >&2
  echo "    2) Delete ${CERT_FILE} and ${KEY_FILE} to regenerate a self-signed cert that includes '${PUBLIC_HOST}'." >&2
  echo "    3) Set PUBLIC_HOST in ${ENV_FILE} (or the environment) to a host covered by the current certificate." >&2
  exit 1
fi
echo "TLS certificate SAN check passed for '${PUBLIC_HOST}' (${HOST_SOURCE})."

# Startup and health-verification knobs. The DEPLOY_* overrides exist so tests
# (stub-driven) and operators can tune timeouts without editing the script.
DEPLOY_WAIT_TIMEOUT="${DEPLOY_WAIT_TIMEOUT:-300}"
DEPLOY_HEALTH_POLL_INTERVAL="${DEPLOY_HEALTH_POLL_INTERVAL:-2}"
DEPLOY_PROBE_ATTEMPTS="${DEPLOY_PROBE_ATTEMPTS:-30}"
DEPLOY_PROBE_INTERVAL="${DEPLOY_PROBE_INTERVAL:-2}"
COMPOSE_SERVICES=(postgres api web)

compose_service_container_id() {
  docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" ps -q "$1" 2>/dev/null | head -n 1 || true
}

container_health_status() {
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$1" 2>/dev/null || true
}

# Prints a "service=status" list when any Compose service is not healthy, or
# nothing when postgres, api and web are all healthy.
unhealthy_services() {
  local svc cid status pending=""
  for svc in "${COMPOSE_SERVICES[@]}"; do
    cid="$(compose_service_container_id "${svc}")"
    if [[ -z "${cid}" ]]; then
      pending="${pending} ${svc}=no-container"
      continue
    fi
    status="$(container_health_status "${cid}")"
    if [[ "${status}" != "healthy" ]]; then
      pending="${pending} ${svc}=${status:-unknown}"
    fi
  done
  printf '%s' "${pending# }"
}

print_failure_diagnostics() {
  echo "" >&2
  echo "Containers were left in place for investigation (no 'docker compose down' was run)." >&2
  echo "  Inspect: docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" ps -a" >&2
  echo "  Logs:    docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" logs --no-color --tail=50 web api postgres" >&2
  echo "" >&2
  echo "--- docker compose ps -a ---" >&2
  docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" ps -a >&2 || true
  echo "" >&2
  echo "--- recent container logs (web, api, postgres; tail 50) ---" >&2
  docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" logs --no-color --tail=50 web api postgres >&2 || true
  echo "" >&2
}

wait_for_services_healthy() {
  local deadline=$(( $(date +%s) + DEPLOY_WAIT_TIMEOUT ))
  local pending
  while :; do
    pending="$(unhealthy_services)"
    if [[ -z "${pending}" ]]; then
      return 0
    fi
    if [[ "$(date +%s)" -ge "${deadline}" ]]; then
      echo "Error: containers did not become healthy within ${DEPLOY_WAIT_TIMEOUT}s: ${pending}." >&2
      return 1
    fi
    sleep "${DEPLOY_HEALTH_POLL_INTERVAL}"
  done
}

echo "Building and starting SmartPack KD full-stack containers..."
COMPOSE_UP_HELP="$(docker compose up --help 2>/dev/null || true)"
COMPOSE_SUPPORTS_WAIT=0
if printf '%s\n' "${COMPOSE_UP_HELP}" | grep -q -- '--wait'; then
  COMPOSE_SUPPORTS_WAIT=1
fi

UP_EXIT=0
if [[ "${COMPOSE_SUPPORTS_WAIT}" -eq 1 ]]; then
  echo "Waiting up to ${DEPLOY_WAIT_TIMEOUT}s for postgres, api and web to become healthy (docker compose up --wait)..."
  docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --build --wait --wait-timeout "${DEPLOY_WAIT_TIMEOUT}" || UP_EXIT=$?
else
  echo "Warning: docker compose does not support 'up --wait'; falling back to polling container health." >&2
  docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --build || UP_EXIT=$?
  if [[ "${UP_EXIT}" -eq 0 ]] && ! wait_for_services_healthy; then
    UP_EXIT=1
  fi
fi

# Double-check container health explicitly: compose --wait exit 0 must really
# mean postgres, api and web are healthy, never just "started".
if [[ "${UP_EXIT}" -eq 0 && "${COMPOSE_SUPPORTS_WAIT}" -eq 1 ]]; then
  UNHEALTHY_LIST="$(unhealthy_services)"
  if [[ -n "${UNHEALTHY_LIST}" ]]; then
    echo "Error: 'docker compose up --wait' returned success but containers are not healthy: ${UNHEALTHY_LIST}." >&2
    UP_EXIT=1
  fi
fi

if [[ "${UP_EXIT}" -ne 0 ]]; then
  if [[ "${COMPOSE_SUPPORTS_WAIT}" -eq 1 ]]; then
    echo "Error: deployment failed while starting containers (exit code ${UP_EXIT}, wait timeout ${DEPLOY_WAIT_TIMEOUT}s); at least one of postgres, api or web did not become healthy." >&2
  else
    echo "Error: deployment failed while starting containers (exit code ${UP_EXIT})." >&2
  fi
  print_failure_diagnostics
  exit 1
fi

# Probe over HTTPS without skipping certificate validation: trust the deployed
# cert (self-signed) or TLS_CA_BUNDLE / system CA store, and verify hostname/IP.
PROBE_HOST="${PUBLIC_HOST}"
CONNECT_TO=""
if cert_covers_host "${CERT_FILE}" "127.0.0.1"; then
  PROBE_HOST="127.0.0.1"
elif cert_covers_host "${CERT_FILE}" "localhost"; then
  PROBE_HOST="localhost"
else
  # Certificate is only valid for PUBLIC_HOST: connect to loopback while keeping
  # PUBLIC_HOST for Host header, SNI and certificate verification.
  CONNECT_TO="$(host_for_url "${PUBLIC_HOST}"):${WEB_HTTPS_PORT}:127.0.0.1:${WEB_HTTPS_PORT}"
fi
PROBE_URL="https://$(host_for_url "${PROBE_HOST}"):${WEB_HTTPS_PORT}"

CA_BUNDLE_PATH=""
TLS_CA_BUNDLE_RAW="$(read_env_var TLS_CA_BUNDLE "")"
if [[ -z "${TLS_CA_BUNDLE_RAW}" ]]; then
  # Keep deploy/.env as the preferred source; fall back to a shell-exported
  # TLS_CA_BUNDLE when the config file does not set it.
  TLS_CA_BUNDLE_RAW="${TLS_CA_BUNDLE:-}"
fi
if [[ -n "${TLS_CA_BUNDLE_RAW}" ]]; then
  if [[ "${TLS_CA_BUNDLE_RAW}" = /* ]]; then
    CA_BUNDLE_PATH="${TLS_CA_BUNDLE_RAW}"
  else
    CA_BUNDLE_PATH="${APP_DIR}/${TLS_CA_BUNDLE_RAW#./}"
  fi
  if [[ ! -f "${CA_BUNDLE_PATH}" ]]; then
    echo "Error: TLS_CA_BUNDLE=${TLS_CA_BUNDLE_RAW} not found at ${CA_BUNDLE_PATH}." >&2
    exit 1
  fi
elif cert_is_self_signed "${CERT_FILE}"; then
  CA_BUNDLE_PATH="${CERT_FILE}"
fi

HTTPS_PROBE_ERROR=""
https_probe() {
  local rc=0
  local err=""
  HTTPS_PROBE_ERROR=""
  if [[ -n "${CA_BUNDLE_PATH}" ]]; then
    if [[ -n "${CONNECT_TO}" ]]; then
      err="$(curl -fsS --cacert "${CA_BUNDLE_PATH}" --connect-to "${CONNECT_TO}" "${PROBE_URL}/api/v1/health" 2>&1 >/dev/null)" || rc=$?
    else
      err="$(curl -fsS --cacert "${CA_BUNDLE_PATH}" "${PROBE_URL}/api/v1/health" 2>&1 >/dev/null)" || rc=$?
    fi
  else
    if [[ -n "${CONNECT_TO}" ]]; then
      err="$(curl -fsS --connect-to "${CONNECT_TO}" "${PROBE_URL}/api/v1/health" 2>&1 >/dev/null)" || rc=$?
    else
      err="$(curl -fsS "${PROBE_URL}/api/v1/health" 2>&1 >/dev/null)" || rc=$?
    fi
  fi
  if [[ "${rc}" -ne 0 ]]; then
    HTTPS_PROBE_ERROR="${err:-curl exited with status ${rc}}"
    return "${rc}"
  fi
  return 0
}

echo "Waiting for HTTPS web & api health checks on ${PROBE_URL}..."
READY=0
LAST_HTTP_RC=0
LAST_HTTP_ERROR=""
LAST_HTTPS_RC=0
LAST_HTTPS_ERROR=""
if command -v curl >/dev/null 2>&1; then
  for _ in $(seq 1 "${DEPLOY_PROBE_ATTEMPTS}"); do
    LAST_HTTP_RC=0
    LAST_HTTP_ERROR="$(curl -fsS "http://127.0.0.1:${WEB_HTTP_PORT}/healthz" 2>&1 >/dev/null)" || LAST_HTTP_RC=$?
    if [[ "${LAST_HTTP_RC}" -eq 0 ]]; then
      LAST_HTTPS_RC=0
      https_probe || LAST_HTTPS_RC=$?
      if [[ "${LAST_HTTPS_RC}" -eq 0 ]]; then
        READY=1
        break
      fi
      LAST_HTTPS_ERROR="${HTTPS_PROBE_ERROR}"
    else
      LAST_HTTPS_RC="skipped"
      LAST_HTTPS_ERROR=""
    fi
    sleep "${DEPLOY_PROBE_INTERVAL}"
  done
fi

echo ""
if [[ "${READY}" -eq 1 ]]; then
  docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" ps
  echo ""
  echo "SmartPack KD is live and healthy (TLS certificate verified without skipping validation):"
else
  echo "Error: SmartPack KD failed HTTPS health verification against ${PROBE_URL}." >&2
  if ! command -v curl >/dev/null 2>&1; then
    echo "  Reason: curl is not installed, so the HTTPS health endpoint could not be verified (certificate validation is never skipped)." >&2
  else
    echo "  Reason: probes did not pass after ${DEPLOY_PROBE_ATTEMPTS} attempt(s) at ${DEPLOY_PROBE_INTERVAL}s intervals." >&2
    echo "  HTTP probe  http://127.0.0.1:${WEB_HTTP_PORT}/healthz -> exit=${LAST_HTTP_RC}${LAST_HTTP_ERROR:+ (${LAST_HTTP_ERROR})}" >&2
    echo "  HTTPS probe ${PROBE_URL}/api/v1/health -> exit=${LAST_HTTPS_RC}${LAST_HTTPS_ERROR:+ (${LAST_HTTPS_ERROR})}" >&2
    echo "  Trust anchor: ${CA_BUNDLE_PATH:-system CA store}; certificate validation was not skipped." >&2
  fi
  print_failure_diagnostics
  exit 1
fi
echo "  URL:            https://$(host_for_url "${PUBLIC_HOST}"):${WEB_HTTPS_PORT}/"
echo "  API Health:     https://$(host_for_url "${PUBLIC_HOST}"):${WEB_HTTPS_PORT}/api/v1/health"
echo "  Initial Admin:  ${DEFAULT_ADMIN_USERNAME} (password stored in ${ENV_FILE}; must be changed on first login)"
echo "  Host source:    ${HOST_SOURCE} (${PUBLIC_HOST})"
if [[ "${LOOPBACK_ONLY}" -eq 1 ]]; then
  echo ""
  echo "  NOTE: Loopback-only acceptance mode — HOST_IP/PUBLIC_HOST was not set, so '${PUBLIC_HOST}' is assumed."
  echo "        Only clients reaching this machine via loopback can validate the certificate."
  echo "        Set PUBLIC_HOST=<server-ip-or-domain> in ${ENV_FILE} (and supply a matching certificate) for remote access."
fi
echo ""
echo "Useful commands:"
echo "  Status:         docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" ps"
echo "  Logs:           docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" logs -f api web"
echo "  Stop:           docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" down"
echo "  DB Backup:      docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" exec -T postgres pg_dump -U ${POSTGRES_ADMIN_USER} ${POSTGRES_DB} > smartpack-backup.sql"
