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

if [[ ! -f "${TLS_CERT_HOST_DIR}/tls.crt" ]] || [[ ! -f "${TLS_CERT_HOST_DIR}/tls.key" ]]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "Error: TLS certificate files missing in ${TLS_CERT_HOST_DIR} and openssl is unavailable." >&2
    exit 1
  fi
  mkdir -p "${TLS_CERT_HOST_DIR}"
  openssl req -x509 -nodes -newkey rsa:2048 -days 365 \
    -keyout "${TLS_CERT_HOST_DIR}/tls.key" \
    -out "${TLS_CERT_HOST_DIR}/tls.crt" \
    -subj "/CN=smartpack.local" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1
  chmod 600 "${TLS_CERT_HOST_DIR}/tls.key"
  chmod 644 "${TLS_CERT_HOST_DIR}/tls.crt"
  echo "Generated self-signed TLS certificate in ${TLS_CERT_HOST_DIR} (replace with CA-signed cert for public domains)."
fi

echo "Building and starting SmartPack KD full-stack containers..."
docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --build

echo "Waiting for HTTPS web & api health checks on https://127.0.0.1:${WEB_HTTPS_PORT}..."
READY=0
if command -v curl >/dev/null 2>&1; then
  for _ in $(seq 1 30); do
    if curl -fsS "http://127.0.0.1:${WEB_HTTP_PORT}/healthz" >/dev/null 2>&1 &&
       curl -kfsS "https://127.0.0.1:${WEB_HTTPS_PORT}/api/v1/health" >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 2
  done
fi

echo ""
docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" ps

HOST_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
HOST_IP="${HOST_IP:-localhost}"

echo ""
if [[ "${READY}" -eq 1 ]]; then
  echo "SmartPack KD is live and healthy:"
else
  echo "SmartPack KD containers started (health check still warming up or curl unavailable):"
fi
echo "  URL:            https://${HOST_IP}:${WEB_HTTPS_PORT}/"
echo "  API Health:     https://${HOST_IP}:${WEB_HTTPS_PORT}/api/v1/health"
echo "  Initial Admin:  ${DEFAULT_ADMIN_USERNAME} (password stored in ${ENV_FILE}; must be changed on first login)"
echo ""
echo "Useful commands:"
echo "  Status:         docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" ps"
echo "  Logs:           docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" logs -f api web"
echo "  Stop:           docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" down"
echo "  DB Backup:      docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" exec -T postgres pg_dump -U ${POSTGRES_ADMIN_USER} ${POSTGRES_DB} > smartpack-backup.sql"
