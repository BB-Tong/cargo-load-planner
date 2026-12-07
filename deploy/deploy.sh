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

if [[ ! -f "${ENV_FILE}" ]]; then
  if [[ ! -f "${ENV_EXAMPLE}" ]]; then
    echo "Error: ${ENV_EXAMPLE} not found." >&2
    exit 1
  fi
  cp "${ENV_EXAMPLE}" "${ENV_FILE}"

  if command -v openssl >/dev/null 2>&1; then
    GENERATED_SECRET="$(openssl rand -hex 24)"
  else
    GENERATED_SECRET="$(LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 48)"
  fi

  TMP_ENV="${ENV_FILE}.tmp"
  sed "s|^JWT_SECRET=.*|JWT_SECRET=${GENERATED_SECRET}|" "${ENV_FILE}" > "${TMP_ENV}"
  mv "${TMP_ENV}" "${ENV_FILE}"
  chmod 600 "${ENV_FILE}"
  echo "Created ${ENV_FILE} from .env.example with a generated JWT_SECRET."
  echo "Please review passwords in ${ENV_FILE} before exposing to production."
fi

# Read WEB_PORT & DEFAULT_ADMIN_USERNAME safely for summary output
WEB_PORT="$(grep -E '^WEB_PORT=' "${ENV_FILE}" | tail -n 1 | cut -d '=' -f2- || echo "8080")"
WEB_PORT="${WEB_PORT:-8080}"
DEFAULT_ADMIN_USERNAME="$(grep -E '^DEFAULT_ADMIN_USERNAME=' "${ENV_FILE}" | tail -n 1 | cut -d '=' -f2- || echo "admin")"
DEFAULT_ADMIN_USERNAME="${DEFAULT_ADMIN_USERNAME:-admin}"

echo "Building and starting SmartPack KD full-stack containers..."
docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --build

echo "Waiting for web & api health checks on http://127.0.0.1:${WEB_PORT}..."
READY=0
if command -v curl >/dev/null 2>&1; then
  for _ in $(seq 1 30); do
    if curl -fsS "http://127.0.0.1:${WEB_PORT}/healthz" >/dev/null 2>&1 &&
       curl -fsS "http://127.0.0.1:${WEB_PORT}/api/v1/health" >/dev/null 2>&1; then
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
echo "  URL:            http://${HOST_IP}:${WEB_PORT}/"
echo "  API Health:     http://${HOST_IP}:${WEB_PORT}/api/v1/health"
echo "  Initial Admin:  ${DEFAULT_ADMIN_USERNAME} (update default password on first login)"
echo ""
echo "Useful commands:"
echo "  Status:         docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" ps"
echo "  Logs:           docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" logs -f api web"
echo "  Stop:           docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" down"
echo "  DB Backup:      docker compose --env-file \"${ENV_FILE}\" -f \"${COMPOSE_FILE}\" exec -T postgres pg_dump -U smartpack_admin smartpack > smartpack-backup.sql"
