#!/usr/bin/env bash
# Smoke-tests a service image built from apps/<service>/Dockerfile (used by CI; works locally too).
#   tools/build/smoke-test-image.sh worker|pingback [image]
# worker:   started without its variables, it must load its dependencies and refuse to start.
# pingback: started in development, it must answer GET /health, then stop cleanly on SIGTERM.
set -euo pipefail

service="${1:?usage: smoke-test-image.sh worker|pingback [image]}"
image="${2:-cq-${service}}"

case "$service" in
  worker)
    set +e
    output="$(docker run --rm -e APP_ENV=staging "$image" 2>&1)"
    status=$?
    set -e
    echo "$output"
    if [ "$status" -ne 1 ] || ! grep -q "REDIS_URL is missing" <<<"$output"; then
      echo "FAIL: expected exit 1 naming REDIS_URL (got exit $status)" >&2
      exit 1
    fi
    ;;
  pingback)
    name="cq-pingback-smoke-$$"
    docker run -d --name "$name" -e APP_ENV=development -p 127.0.0.1:18080:8080 "$image" >/dev/null
    trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
    for _ in $(seq 1 30); do
      if curl -sf http://127.0.0.1:18080/health >/dev/null; then break; fi
      sleep 1
    done
    body="$(curl -sf http://127.0.0.1:18080/health)"
    echo "GET /health -> $body"
    [ "$body" = '{"status":"ok","service":"pingback"}' ] || { echo "FAIL: unexpected health answer" >&2; exit 1; }
    docker stop "$name" >/dev/null
    logs="$(docker logs "$name" 2>&1)"
    echo "$logs"
    grep -q "pingback stopping (SIGTERM)" <<<"$logs" || { echo "FAIL: no clean stop on SIGTERM" >&2; exit 1; }
    [ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = "0" ] || { echo "FAIL: non-zero exit after SIGTERM" >&2; exit 1; }
    ;;
  *)
    echo "unknown service: $service" >&2
    exit 2
    ;;
esac
echo "OK: $service image"
