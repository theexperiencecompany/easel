#!/bin/bash
# Starts an app bundle in the background with the test driver inside, or sends it commands.
#   drive.sh start build/Easel.app   drive.sh send "click 100 80" "shot /tmp/a.png"   drive.sh log   drive.sh stop
set -euo pipefail
cd "$(dirname "$0")/../.."
dir="${DRIVE_DIR:-$PWD/.tmp/app/drive}"
mkdir -p "$dir"
case "$1" in
start)
    clang -dynamiclib -fobjc-arc -Wall app/tests/driver.m -framework AppKit -framework QuartzCore -framework WebKit -o "$dir/driver.dylib"
    rm -f "$dir/pipe" "$dir/err.log"
    open -g -n "$2" --stderr "$dir/err.log" --env "EASEL_DRIVE=$dir/pipe" --env "DYLD_INSERT_LIBRARIES=$dir/driver.dylib" \
        --env "EASEL_DIR=${EASEL_DIR:-$HOME/.easel}" --env "EASEL_PORT=${EASEL_PORT:-4777}" ${EASEL_DRIVE_TRACE:+--env EASEL_DRIVE_TRACE=1}
    for _ in $(seq 50); do [ -p "$dir/pipe" ] && break; sleep 0.1; done
    pgrep -nf "$2/Contents/MacOS/Easel" | tee "$dir/pid" ;;
send) shift; for line in "$@"; do printf '%s\n' "$line" > "$dir/pipe"; sleep "${WAIT:-0.4}"; done ;;
log) tail -n "${2:-20}" "$dir/err.log" ;;
stop) kill "$(cat "$dir/pid")" ;;
esac
