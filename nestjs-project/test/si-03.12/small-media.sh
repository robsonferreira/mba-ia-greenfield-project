#!/usr/bin/env bash
set -euo pipefail
[[ ${SI312_RUN:-} == si312-* && -n ${SI312_SCRATCH:-} ]]
dc() { docker compose -p "$SI312_RUN" -f compose.yaml -f test/si-03.12/compose.yaml "$@"; }
query() { dc exec -T db psql -v ON_ERROR_STOP=1 -U streamtube -d streamtube_setup_test "$@"; }
client() { python3 test/si-03.12/client.py "$1" "$SI312_SCRATCH" "$2" "${@:3}"; }
cp "$SI312_SCRATCH/upload.json" "$SI312_SCRATCH/limit-video.json"
dc exec -T nestjs-api ffmpeg -y -v error -f lavfi -i testsrc2=size=640x360:rate=24 -t 16 -c:v libx264 -threads 2 -preset ultrafast -pix_fmt yuv420p -g 12 -sc_threshold 0 -b:v 3M -minrate 3M -maxrate 3M -bufsize 3M -x264-params nal-hrd=cbr /tmp/si312-late.mp4
dc exec -T nestjs-api ffmpeg -y -v error -f lavfi -i testsrc2=size=160x90:rate=10:duration=2 -c:v mpeg4 -threads 1 /tmp/si312-unsupported.mp4
dc cp nestjs-api:/tmp/si312-late.mp4 "$SI312_SCRATCH/late.mp4"
dc cp nestjs-api:/tmp/si312-unsupported.mp4 "$SI312_SCRATCH/unsupported.mp4"
python3 - "$SI312_SCRATCH" <<'PY'
import struct,sys
from pathlib import Path
p=Path(sys.argv[1])
mp4=(p/'late.mp4').read_bytes()
i=0
while i+8<len(mp4):
    size, kind=struct.unpack('>I4s',mp4[i:i+8])
    if kind==b'moov': break
    assert size>=8
    i+=size
assert kind==b'moov' and i<8*1024*1024
padding=struct.pack('>I4s',12*1024*1024,b'free')+bytes(12*1024*1024-8)
(p/'fallback.mp4').write_bytes(mp4+padding)
(p/'requires-copy.mp4').write_bytes(mp4[:i]+padding+mp4[i:])
PY
SI312_WORKER_MODE=remux-failure dc up -d --no-deps --force-recreate video-worker
submit() {
  local file=$SI312_SCRATCH/$1.mp4
  client setup "$file"
  client small "$file"
  client complete "$file" --inventory small
  cp "$SI312_SCRATCH/upload.json" "$SI312_SCRATCH/$1-video.json"
  code=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["code"])' "$SI312_SCRATCH/upload.json")
  [[ $code =~ ^[A-Za-z0-9]{12}$ ]]
}
await_state() {
  local wanted=$1
  for ((check=0; check<50; check++)); do
    stage=$(query -Atc "SELECT state FROM videos WHERE code='$code'")
    [[ $stage == "$wanted" ]] && return 0
    sleep 1
  done
  return 1
}
submit fallback
await_state ready
fallback_row="SELECT code,state,original_key,playback_key,metadata FROM videos WHERE code='$code'"
query -c "$fallback_row"
test "$(query -Atc "SELECT original_key=playback_key AND metadata->'partialPlayback'->>'outcome'='frame_decoded' FROM videos WHERE code='$code'")" = t
submit requires-copy
await_state error
query -c "SELECT v.code,v.state,v.error_code,v.error_message,a.attempt_number,a.status FROM videos v JOIN video_processing_attempts a ON a.video_id=v.id WHERE v.code='$code' ORDER BY a.attempt_number"
test "$(query -Atc "SELECT count(*) FROM video_processing_attempts a JOIN videos v ON v.id=a.video_id WHERE v.code='$code' AND a.status='retry'")" = 2
client status "$SI312_SCRATCH/requires-copy.mp4"
SI312_WORKER_MODE=normal dc up -d --no-deps --force-recreate video-worker
submit late
await_state ready
query -c "SELECT code,state,original_key,playback_key,duration_ms FROM videos WHERE code='$code'"
test "$(query -Atc "SELECT original_key<>playback_key FROM videos WHERE code='$code'")" = t
client download "$SI312_SCRATCH/late.mp4"
submit unsupported
await_state error
client status "$SI312_SCRATCH/unsupported.mp4"
test "$(query -Atc "SELECT error_code FROM videos WHERE code='$code'")" = UNSUPPORTED_FORMAT
