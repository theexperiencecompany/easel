#!/bin/bash
# Starts an app bundle in the background with the test driver inside, or sends it commands.
#   drive.sh start build/Easel.app   drive.sh send "click 100 80" "shot /tmp/a.png"   drive.sh log   drive.sh stop
set -euo pipefail
cd "$(dirname "$0")/../.."
dir="${DRIVE_DIR:-$PWD/.tmp/app/drive}"
mkdir -p "$dir"
name=EaselTest
case "$1" in
start)
    # One test copy at a time. The person's own Easel goes on beside it, with other data, another port and another name.
    if running=$(pgrep -x "$name"); then echo "A test copy already runs as $running" >&2; exit 1; fi
    # Nobody may see a test copy: it gets a screen that does not exist, and no icon in the Dock.
    unseen="$PWD/.tmp/unseen"
    mkdir -p "$unseen"
    if ! pgrep -qf "$unseen/display"; then
        clang -fobjc-arc -Wall app/tests/display.m -undefined dynamic_lookup -framework Foundation -framework CoreGraphics -o "$unseen/display"
        nohup "$unseen/display" > "$unseen/display.log" 2>&1 &
        for _ in $(seq 60); do [ -s "$unseen/display.log" ] && break; sleep 0.1; done
        grep -q Hz "$unseen/display.log" || { echo "no unseen screen, so nothing was started"; exit 1; }
    fi
    app="$dir/Easel.app"
    [ "$2" -ef "$app" ] || { rm -rf "$app"; cp -Rc "$2" "$app"; }
    plutil -replace LSUIElement -bool true "$app/Contents/Info.plist"
    plutil -replace CFBundleIdentifier -string io.heygaia.easel.test "$app/Contents/Info.plist"
    plutil -replace CFBundleExecutable -string "$name" "$app/Contents/Info.plist"
    mv -f "$app/Contents/MacOS/Easel" "$app/Contents/MacOS/$name" 2>/dev/null || true
    codesign --force --sign - "$app" 2>/dev/null
    clang -dynamiclib -fobjc-arc -Wall app/tests/driver.m -framework AppKit -framework QuartzCore -framework WebKit -o "$dir/driver.dylib"
    rm -f "$dir/pipe" "$dir/err.log"
    open -g -n "$app" --stderr "$dir/err.log" --env "EASEL_DRIVE=$dir/pipe" --env "DYLD_INSERT_LIBRARIES=$dir/driver.dylib" \
        --env "EASEL_DIR=${EASEL_DIR:-$HOME/.easel-test}" --env "EASEL_PORT=${EASEL_PORT:-4877}" ${EASEL_DRIVE_TRACE:+--env EASEL_DRIVE_TRACE=1}
    for _ in $(seq 50); do [ -p "$dir/pipe" ] && break; sleep 0.1; done
    pgrep -nx "$name" | tee "$dir/pid" ;;
send) shift; pgrep -qx "$name" || { echo "no test copy runs"; exit 1; }; for line in "$@"; do printf '%s\n' "$line" > "$dir/pipe"; sleep "${WAIT:-0.4}"; done ;;
log) tail -n "${2:-20}" "$dir/err.log" ;;
stop) kill "$(cat "$dir/pid")" ;;
screen-off) pkill -f "$PWD/.tmp/unseen/display" ;;
esac
