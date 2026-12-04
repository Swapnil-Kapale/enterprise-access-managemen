#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# push-images.sh
# ----------------------------------------------------------------------------
# Builds, tags, and pushes all container images to Docker Hub.
#
# Images are version-tagged :1.0.0 (never :latest). The image names come from
# docker-compose.yml as ${DOCKER_HUB_USER}/<svc>:1.0.0, so we build with
# Compose (which stamps those tags) and then docker push each one.
#
# Requires: DOCKER_HUB_USER set in the environment (or in .env), and a prior
# `docker login`.
#
#   export DOCKER_HUB_USER=yourdockerhubusername
#   docker login
#   ./scripts/push-images.sh
# ============================================================================

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

TAG="${TAG:-1.0.0}"

# Pull DOCKER_HUB_USER from .env if not already exported.
if [[ -z "${DOCKER_HUB_USER:-}" && -f "${REPO_ROOT}/.env" ]]; then
  # shellcheck disable=SC1091
  DOCKER_HUB_USER="$(grep -E '^DOCKER_HUB_USER=' "${REPO_ROOT}/.env" | head -1 | cut -d= -f2-)"
fi

if [[ -z "${DOCKER_HUB_USER:-}" ]]; then
  echo "ERROR: DOCKER_HUB_USER is not set (env or .env). Export it and retry:" >&2
  echo "       export DOCKER_HUB_USER=yourdockerhubusername" >&2
  exit 1
fi
export DOCKER_HUB_USER

# The 5 images we publish (core 4 + viz). frontend/nginx are not published here.
SERVICES=(catalog-service employee-service access-service notification-service viz-service)

echo "============================================================"
echo " PUSH IMAGES"
echo "   registry : ${DOCKER_HUB_USER}"
echo "   tag      : ${TAG}"
echo "   images   : ${SERVICES[*]}"
echo "============================================================"
echo

# Pick the Compose CLI form available.
if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
else
  echo "ERROR: neither 'docker compose' nor 'docker-compose' is available." >&2
  exit 1
fi

echo "[Step 1] Building all images with Compose (tags images as ${DOCKER_HUB_USER}/<svc>:${TAG})"
echo "   \$ ${COMPOSE[*]} build ${SERVICES[*]}"
"${COMPOSE[@]}" build "${SERVICES[@]}"
echo

echo "[Step 2] Pushing each image to Docker Hub"
for svc in "${SERVICES[@]}"; do
  IMAGE="${DOCKER_HUB_USER}/${svc}:${TAG}"
  echo "   --- ${IMAGE} ---"
  echo "   \$ docker push ${IMAGE}"
  docker push "${IMAGE}"
  echo
done

echo "============================================================"
echo " PUSH COMPLETE — the following images are on Docker Hub:"
for svc in "${SERVICES[@]}"; do
  echo "   ${DOCKER_HUB_USER}/${svc}:${TAG}"
done
echo "============================================================"
