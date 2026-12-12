#!/usr/bin/env bash
set -euo pipefail
[[ ${SI312_RUN:-} == si312-* && -n ${SI312_SCRATCH:-} ]]
dc() { docker compose -p "$SI312_RUN" -f compose.yaml -f test/si-03.12/compose.yaml "$@"; }
query() { dc exec -T db psql -v ON_ERROR_STOP=1 -U streamtube -d streamtube_setup_test "$@"; }
read_field() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$1" "$2"; }
tool() { dc exec -T nestjs-api node -r dotenv/config -r ts-node/register/transpile-only test/si-03.12/process.cjs "$@"; }
code=$(read_field "$SI312_SCRATCH/upload.json" code)
[[ $code =~ ^[A-Za-z0-9]{12}$ ]]
evidence="$SI312_SCRATCH/ready-before-replay.json"

dc stop redis
python3 test/si-03.12/client.py complete "$SI312_SCRATCH" "$SI312_SCRATCH/limit.mp4"
query -c "SELECT v.id, v.channel_id, v.code, v.version, v.state, v.original_bytes, v.original_key, u.id AS upload_id, u.phase, o.id AS event_id, o.sent_at FROM videos v JOIN video_uploads u ON u.video_id=v.id AND u.version=v.version JOIN video_outbox o ON o.video_id=v.id AND o.version=v.version WHERE v.code='$code'"
test "$(query -Atc "SELECT count(*) FROM video_outbox o JOIN videos v ON v.id = o.video_id AND v.version = o.version WHERE v.code='$code' AND o.sent_at IS NULL")" = 1
event=$(query -Atc "SELECT o.id FROM video_outbox o JOIN videos v ON v.id=o.video_id AND v.version=o.version WHERE v.code='$code'")
dc start redis
SI312_WORKER_MODE=after-cover dc up -d --no-deps video-worker
for ((check=0; check<150; check++)); do
  if [[ -s "$SI312_SCRATCH/work/cover-checkpoint.json" ]]; then break; fi
  sleep 1
done
cat "$SI312_SCRATCH/work/cover-checkpoint.json"
test "$(query -Atc "SELECT state FROM videos WHERE code='$code'")" = processing
query -c "SELECT v.code,v.state,v.cover_key,a.id AS attempt,a.status,o.sent_at FROM videos v JOIN video_processing_attempts a ON a.id=v.current_attempt_id JOIN video_outbox o ON o.video_id=v.id AND o.version=v.version WHERE v.code='$code'"
dc kill -s SIGKILL video-worker
SI312_WORKER_MODE=normal dc up -d --no-deps --force-recreate video-worker
for ((check=0; check<160; check++)); do
  state=$(query -Atc "SELECT state FROM videos WHERE code='$code'")
  if [[ $state != processing ]]; then break; fi
  sleep 1
done
test "$state" = ready
ready_row="SELECT row_to_json(result) FROM (SELECT id, channel_id, code, version, state, cover_key, playback_key, duration_ms, metadata, current_attempt_id FROM videos WHERE code='$code') result"
query -Atc "$ready_row" > "$evidence"
cover=$(read_field "$evidence" cover_key)
tool object "$cover" > "$SI312_SCRATCH/cover-before-replay.json"
tool job "$event"
tool replay "$event"
for ((check=0; check<60; check++)); do
  status=$(tool job "$event")
  if [[ $status == *'"state":"completed"'* ]]; then break; fi
  sleep 1
done
printf '%s\n' "$status"
[[ $status == *'"state":"completed"'* ]]
query -Atc "$ready_row" | cmp "$evidence" -
tool object "$cover" | cmp "$SI312_SCRATCH/cover-before-replay.json" -
cat "$evidence" "$SI312_SCRATCH/cover-before-replay.json"
query -c "SELECT a.id, a.attempt_number, a.status, a.cover_key FROM video_processing_attempts a JOIN videos v ON v.id=a.video_id WHERE v.code='$code' ORDER BY a.attempt_number"
python3 test/si-03.12/client.py download "$SI312_SCRATCH" "$SI312_SCRATCH/limit.mp4"
