#!/usr/bin/env bash
# CI check of the backend's production image (User Story 1.4.3, AB#256, task AB#259).
#   1. Its size, which must stay under 250 MB (the story's acceptance criterion).
#   2. What it contains: no test tools and no tests, only what the API needs to run.
#   3. How long it takes from `docker run` until /health answers.
# Usage: check_backend_image.sh <image tag>. The image runs with no settings, so in dev mode
# (in-memory storage): no secrets are needed, and the startup time is the app's own.
set -euo pipefail

IMAGE="${1:?usage: check_backend_image.sh <image tag>}"
LIMIT_BYTES=250000000      # 250 MB, as `docker images` counts them
STARTUP_LIMIT_SECONDS=30

size=$(docker image inspect --format '{{.Size}}' "$IMAGE")
echo "Image size: $((size / 1000000)) MB (limit $((LIMIT_BYTES / 1000000)) MB)"
if [ "$size" -ge "$LIMIT_BYTES" ]; then
  echo "FAIL: the image is 250 MB or more"
  exit 1
fi

echo "Contents:"
docker run --rm --entrypoint sh "$IMAGE" -c '
  set -e
  if python -c "import pytest" 2>/dev/null; then echo "FAIL: pytest is installed"; exit 1; fi
  if [ -e /app/tests ] || [ -e /app/scripts ]; then echo "FAIL: tests or scripts were copied"; exit 1; fi
  if command -v gcc >/dev/null 2>&1; then echo "FAIL: a compiler is installed"; exit 1; fi
  echo "  no pytest, no tests or scripts, no compiler"
  du -sh /app /usr/local/lib/python3.12/site-packages | sed "s/^/  /"
'

name="backend-startup-$$"
started=$(date +%s.%N)
docker run -d --name "$name" -p 8000:8000 "$IMAGE" >/dev/null
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
until curl -fsS http://localhost:8000/health >/dev/null 2>&1; do
  now=$(date +%s.%N)
  if awk -v a="$now" -v b="$started" -v l="$STARTUP_LIMIT_SECONDS" 'BEGIN { exit !(a - b > l) }'; then
    echo "FAIL: /health did not answer within ${STARTUP_LIMIT_SECONDS} s"
    docker logs "$name" | tail -20
    exit 1
  fi
  sleep 0.2
done
ended=$(date +%s.%N)
awk -v a="$ended" -v b="$started" 'BEGIN { printf "Startup: /health answered %.1f s after docker run\n", a - b }'
