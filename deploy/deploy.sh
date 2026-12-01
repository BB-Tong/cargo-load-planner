#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-8080}"
CONTAINER_NAME="${CONTAINER_NAME:-smartpack-demo}"
NGINX_IMAGE="${NGINX_IMAGE:-nginx:alpine}"

APP_DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ ! -f "${APP_DIR}/dist/index.html" ]]; then
  echo "Error: ${APP_DIR}/dist/index.html not found." >&2
  exit 1
fi

if [[ ! -f "${APP_DIR}/nginx.conf" ]]; then
  echo "Error: ${APP_DIR}/nginx.conf not found." >&2
  exit 1
fi

chmod -R a+rX "${APP_DIR}/dist"
chmod a+r "${APP_DIR}/nginx.conf"

MOUNT_OPT="ro"
if command -v getenforce >/dev/null 2>&1; then
  if [[ "$(getenforce 2>/dev/null || true)" == "Enforcing" ]]; then
    MOUNT_OPT="ro,Z"
  fi
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker command not found on this host." >&2
  echo "Fallback (zero-Docker): cd \"${APP_DIR}/dist\" && nohup python3 -m http.server ${PORT} --bind 0.0.0.0 >/tmp/smartpack-demo.log 2>&1 &" >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Error: cannot access Docker daemon. Try running with sudo: sudo ./deploy.sh" >&2
  exit 1
fi

if ! docker image inspect "$NGINX_IMAGE" >/dev/null 2>&1; then
  echo "Image ${NGINX_IMAGE} not found locally, pulling..."
  if ! docker pull "$NGINX_IMAGE"; then
    echo "" >&2
    echo "Error: failed to pull ${NGINX_IMAGE}." >&2
    echo "Available local nginx images:" >&2
    docker images --format '{{.Repository}}:{{.Tag}}' | grep -i nginx || echo "  (none)" >&2
    echo "" >&2
    echo "Retry with a local image: NGINX_IMAGE=<local_image> ./deploy.sh" >&2
    echo "Or zero-Docker fallback: cd \"${APP_DIR}/dist\" && nohup python3 -m http.server ${PORT} --bind 0.0.0.0 >/tmp/smartpack-demo.log 2>&1 &" >&2
    exit 1
  fi
fi

docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true

if command -v ss >/dev/null 2>&1; then
  if ss -ltn | awk '{print $4}' | grep -qE "(^|:)${PORT}$"; then
    echo "Error: port ${PORT} is already in use on this host." >&2
    echo "Run with another port: PORT=8088 ./deploy.sh" >&2
    exit 1
  fi
fi

docker run -d \
  --name "$CONTAINER_NAME" \
  --restart unless-stopped \
  -p "${PORT}:80" \
  -v "${APP_DIR}/dist:/usr/share/nginx/html:${MOUNT_OPT}" \
  -v "${APP_DIR}/nginx.conf:/etc/nginx/conf.d/default.conf:${MOUNT_OPT}" \
  "$NGINX_IMAGE" >/dev/null

sleep 1

echo "Container status:"
docker ps --filter "name=^/${CONTAINER_NAME}$" --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"

if command -v curl >/dev/null 2>&1; then
  if curl -fsS "http://127.0.0.1:${PORT}/healthz" >/dev/null; then
    STATUS_CODE="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/")"
    echo "Health check: /healthz ok, / HTTP ${STATUS_CODE}"
  else
    echo "Warning: local health check failed; inspect logs with: docker logs ${CONTAINER_NAME}" >&2
  fi
fi

HOST_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
HOST_IP="${HOST_IP:-<SERVER_IP>}"

echo ""
echo "SmartPack KD Demo is live:"
echo "  Main URL:   http://${HOST_IP}:${PORT}/"
echo "  Legacy URL: http://${HOST_IP}:${PORT}/?mode=legacy"
echo ""
echo "Useful commands:"
echo "  Logs:       docker logs -f ${CONTAINER_NAME}"
echo "  Stop:       docker rm -f ${CONTAINER_NAME}"
echo "  Other port: PORT=8088 ./deploy.sh"
