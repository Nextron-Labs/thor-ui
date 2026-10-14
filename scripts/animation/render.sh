#!/bin/sh
# Renders the explainer in 10 s segments (retrying a segment if Electron gets killed) and joins them.
#   scripts/animation/render.sh <out.mp4> [ffmpeg]
set -eu
cd "$(dirname "$0")/../.."
OUT=${1:-demo/out/thor-ui-explainer.mp4}
FFMPEG=${2:-ffmpeg}
TMP=$(mktemp -d)
TOTAL=86
LIST="$TMP/list.txt"
: > "$LIST"
s=0
while [ "$s" -lt "$TOTAL" ]; do
  e=$((s + 10)); [ "$e" -gt "$TOTAL" ] && e=$TOTAL
  tries=0
  until node_modules/.bin/electron scripts/animation/render.cjs "$TMP/seg-$s.mp4" --from "$s" --to "$e" --ffmpeg "$FFMPEG" >"$TMP/log-$s.txt" 2>&1 && [ -s "$TMP/seg-$s.mp4" ] && grep -q '^done' "$TMP/log-$s.txt"; do
    tries=$((tries + 1)); [ "$tries" -ge 5 ] && { echo "segment $s failed"; exit 1; }
    echo "segment $s retry $tries"
  done
  echo "file '$TMP/seg-$s.mp4'" >> "$LIST"
  echo "segment $s-$e done"
  s=$e
done
"$FFMPEG" -y -loglevel error -f concat -safe 0 -i "$LIST" -c copy "$OUT"
echo "done $OUT"
