#!/usr/bin/env bash
# Smoke-tests a service image built from apps/<service>/Dockerfile (used by CI; works locally too).
#   tools/build/smoke-test-image.sh worker|pingback|renderer [image]
# worker:   started without its variables, it must load its dependencies and refuse to start.
# pingback: started in development, it must answer GET /health, then stop cleanly on SIGTERM.
# renderer: with 1 GB of memory, as on Railway, it must print a stand-in report of two A4 pages, with
#           Devanagari in it, then stop cleanly on SIGTERM.
set -euo pipefail

service="${1:?usage: smoke-test-image.sh worker|pingback|renderer [image]}"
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
  renderer)
    run="cq-renderer-smoke-$$"
    pdf="$(mktemp)"
    trap 'docker rm -f "$run" "$run-app" >/dev/null 2>&1 || true; docker network rm "$run" >/dev/null 2>&1 || true; rm -f "$pdf"' EXIT
    docker network create "$run" >/dev/null
    # The image's own Node plays the web app: one page, marked printable as a report is.
    page='<!doctype html><title>Smoke test</title><style>@page{size:A4}section{break-after:page}section:last-child{break-after:auto}</style><main data-printable><section>One</section><section>छोटे व्यवसाय 😀</section></main>'
    docker run -d --name "$run-app" --network "$run" -e PAGE="$page" "$image" node -e \
      "require('node:http').createServer((q, r) => r.setHeader('content-type', 'text/html; charset=utf-8').end(process.env.PAGE)).listen(3000)" >/dev/null
    token="smoke-test-token-smoke-test-token"
    docker run -d --name "$run" --network "$run" --memory 1g -e APP_ENV=development -e RENDERER_TOKEN="$token" \
      -e APP_URL="http://$run-app:3000" -p 127.0.0.1:18090:8090 "$image" >/dev/null
    for _ in $(seq 1 30); do
      if curl -sf http://127.0.0.1:18090/health >/dev/null; then break; fi
      sleep 1
    done
    path="/a/$(printf 'x%.0s' $(seq 1 43))"
    code="$(curl -s -o "$pdf" -w '%{http_code}' -X POST -H "authorization: Bearer $token" \
      -H 'content-type: application/json' -d "{\"path\":\"$path\"}" http://127.0.0.1:18090/pdf || true)"
    docker stop "$run" >/dev/null
    logs="$(docker logs "$run" 2>&1)"
    echo "$logs"
    [ "$code" = "200" ] || { echo "FAIL: the print answered HTTP $code" >&2; exit 1; }
    [ "$(head -c 5 "$pdf")" = "%PDF-" ] || { echo "FAIL: not a PDF" >&2; exit 1; }
    # Chromium ends "/Type /Page" with a line break; a count of none must reach the message below.
    pages="$({ LC_ALL=C grep -aoE '/Type */Page($|[^s])' "$pdf" || true; } | wc -l | tr -d ' ')"
    boxes="$({ LC_ALL=C grep -aoE '/MediaBox *\[[^]]*\]' "$pdf" || true; } | sort -u)"
    echo "printed $pages pages, $(wc -c < "$pdf" | tr -d ' ') bytes, $boxes"
    [ "$pages" = "2" ] || { echo "FAIL: expected 2 pages" >&2; exit 1; }
    grep -q '\[0 0 59[45][0-9.]* 84[12][0-9.]*\]' <<<"$boxes" || { echo "FAIL: the pages are not A4" >&2; exit 1; }
    ! grep -q "$path" <<<"$logs" || { echo "FAIL: the log repeats the report's address" >&2; exit 1; }
    grep -q "renderer: Chromium" <<<"$logs" || { echo "FAIL: the image holds no browser" >&2; exit 1; }
    grep -q "renderer stopping (SIGTERM)" <<<"$logs" || { echo "FAIL: no clean stop on SIGTERM" >&2; exit 1; }
    [ "$(docker inspect -f '{{.State.ExitCode}}' "$run")" = "0" ] || { echo "FAIL: non-zero exit after SIGTERM" >&2; exit 1; }
    ;;
  *)
    echo "unknown service: $service" >&2
    exit 2
    ;;
esac
echo "OK: $service image"
