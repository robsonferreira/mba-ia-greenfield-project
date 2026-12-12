#!/usr/bin/env bash
set -euo pipefail
[[ ${SI312_RUN:-} == si312-* && -n ${SI312_SCRATCH:-} ]]
umask 077
mkdir -p "$SI312_SCRATCH/work"
test ! -e "$SI312_SCRATCH/limit.mp4"
dc() { docker compose -p "$SI312_RUN" -f compose.yaml -f test/si-03.12/compose.yaml "$@"; }
tool() { dc exec -T nestjs-api node -r dotenv/config -r ts-node/register/transpile-only test/si-03.12/process.cjs "$@"; }

df -B1 "$SI312_SCRATCH" "$(docker info --format '{{.DockerRootDir}}')"
dc config -q
dc up -d --wait db mailpit minio redis redis-completion-test
dc run -T --rm --no-deps --build nestjs-api npm run migration:run
dc up -d --no-deps nestjs-api
for ((check=0; check<60; check++)); do
  if curl -fsS "http://127.0.0.1:${SI312_API_PORT:-13000}/" >/dev/null 2>&1; then break; fi
  sleep 1
done
tool owner > "$SI312_SCRATCH/owner.json"
tool owner > "$SI312_SCRATCH/other.json"
dc exec -T nestjs-api ffmpeg -v error -f lavfi -i 'testsrc2=size=640x360:rate=24:duration=16' -c:v libx264 -threads 2 -pix_fmt yuv420p -g 12 -movflags +faststart /tmp/si312-source.mp4
dc cp nestjs-api:/tmp/si312-source.mp4 "$SI312_SCRATCH/limit.mp4"
python3 test/si-03.12/client.py prepare "$SI312_SCRATCH" "$SI312_SCRATCH/limit.mp4"
python3 test/si-03.12/client.py setup "$SI312_SCRATCH" "$SI312_SCRATCH/limit.mp4"
dc exec -T db psql -U streamtube -d streamtube_setup_test -c 'SELECT current_database(), code, channel_id, state FROM videos'
dc exec -T nestjs-api ps -o pid,comm,rss -p 1
python3 test/si-03.12/client.py first "$SI312_SCRATCH" "$SI312_SCRATCH/limit.mp4"
python3 test/si-03.12/client.py resume "$SI312_SCRATCH" "$SI312_SCRATCH/limit.mp4"
dc exec -T nestjs-api ps -o pid,comm,rss -p 1
