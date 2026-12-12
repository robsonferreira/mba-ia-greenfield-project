#!/usr/bin/env bash
set -euo pipefail
[[ ${SI312_RUN:-} == si312-* && -n ${SI312_SCRATCH:-} ]]
dc() { docker compose -p "$SI312_RUN" -f compose.yaml -f test/si-03.12/compose.yaml "$@"; }
query() { dc exec -T db psql -v ON_ERROR_STOP=1 -U streamtube -d streamtube_setup_test "$@"; }
client() { python3 test/si-03.12/client.py "$1" "$SI312_SCRATCH" "$SI312_SCRATCH/requires-copy.mp4" "${@:2}"; }
SI312_WORKER_MODE=remux-failure dc up -d --no-deps --force-recreate video-worker
client setup
client small
client complete --inventory small
cp "$SI312_SCRATCH/upload.json" "$SI312_SCRATCH/retry-success-video.json"
code=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["code"])' "$SI312_SCRATCH/upload.json")
[[ $code =~ ^[A-Za-z0-9]{12}$ ]]
row="SELECT v.code,v.state,a.attempt_number,a.status FROM videos v JOIN video_processing_attempts a ON a.id=v.current_attempt_id WHERE v.code='$code'"
for ((check=0; check<150; check++)); do
  interim=$(query -Atc "$row")
  [[ $interim == "$code|processing|1|retry" ]] && break
  sleep 0.05
done
printf '%s\n' "$interim"
[[ $interim == "$code|processing|1|retry" ]]
dc kill -s SIGKILL video-worker
SI312_WORKER_MODE=normal dc up -d --no-deps --force-recreate video-worker
for ((check=0; check<60; check++)); do
  outcome=$(query -Atc "$row")
  [[ $outcome == "$code|ready|"* ]] && break
  sleep 1
done
printf '%s\n' "$outcome"
[[ $outcome == "$code|ready|"* ]]
query -c "SELECT code,state,original_key,playback_key FROM videos WHERE code='$code'"
client download
