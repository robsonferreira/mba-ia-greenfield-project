#!/usr/bin/env bash
set -euo pipefail
[[ ${SI312_RUN:-} == si312-overflow-* && -n ${SI312_SCRATCH:-} && ${SI312_API_PORT:-13000} != 13000 && ${MINIO_HOST_PORT:-19000} != 19000 ]]
umask 077
mkdir -p -m 700 "$SI312_SCRATCH"
install -d -m 0777 "$SI312_SCRATCH/minio"
dc() { docker compose -p "$SI312_RUN" -f compose.yaml -f test/si-03.12/compose.yaml -f test/si-03.12/storage-on-scratch.yaml "$@"; }
tool() { dc exec -T nestjs-api node -r dotenv/config -r ts-node/register/transpile-only test/si-03.12/process.cjs "$@"; }
query() { dc exec -T db psql -v ON_ERROR_STOP=1 -U streamtube -d streamtube_setup_test "$@"; }
client() { python3 test/si-03.12/client.py "$1" "$SI312_SCRATCH" "$SI312_SCRATCH/unused"; }

df -B1 "$SI312_SCRATCH"
dc up -d --wait db minio redis mailpit
dc run -T --rm --no-deps --build nestjs-api npm run migration:run >/dev/null
dc up -d --no-deps nestjs-api
for ((check=0; check<60; check++)); do
  if curl -fsS "http://127.0.0.1:$SI312_API_PORT/" >/dev/null 2>&1; then break; fi
  sleep 1
done
tool owner >"$SI312_SCRATCH/owner.json"
client setup-oversize
client oversize
client reject
code=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["code"])' "$SI312_SCRATCH/upload.json")
[[ $code =~ ^[A-Za-z0-9]{12}$ ]]
query -c "SELECT current_database(),v.code,v.state,u.phase,u.original_key,(SELECT count(*) FROM video_outbox o WHERE o.video_id=v.id) AS events FROM videos v JOIN video_uploads u ON u.video_id=v.id WHERE v.code='$code'"
key=$(query -Atc "SELECT u.original_key FROM videos v JOIN video_uploads u ON u.video_id=v.id WHERE v.code='$code' AND v.state='draft' AND u.phase='open'")
test -n "$key"
tool head "$key" | tee "$SI312_SCRATCH/no-object.json"
grep -q '"bytes":null' "$SI312_SCRATCH/no-object.json"
