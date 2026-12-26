#!/bin/bash
# Opens Easel in every way there is and checks that one process stays, the first one. Unseen, as
# every test: drive.sh starts the first, and whatever is opened after it carries the same driver, so
# even one that wrongly stayed would be on the screen that does not exist.
#   one.sh build/Easel.app
set -euo pipefail
cd "$(dirname "$0")/../.."
drive=app/tests/drive.sh
dir="${DRIVE_DIR:-$PWD/.tmp/app/drive}"
state=$(mktemp -d)
copy=$(mktemp -d)
clean() {
    # Only what runs from the two places this test opens it from.
    for pid in $(pgrep -x Easel); do
        case "$(ps -o command= -p "$pid")" in "$dir"/Easel.app/* | "$copy"/* | /private"$copy"/*) kill "$pid" ;; esac
    done
    rm -rf "$state" "$copy"
}
trap clean EXIT
export EASEL_DIR="$state" EASEL_PORT=4790
$drive start "$1" >/dev/null
app="$dir/Easel.app"
cp -Rc "$app" "$copy/"
driver="$dir/driver.dylib"
env=(--env "EASEL_DIR=$state" --env "EASEL_PORT=$EASEL_PORT" --env "EASEL_DRIVE=$dir/second" --env "DYLD_INSERT_LIBRARIES=$driver")
for _ in $(seq 50); do [ -s "$state/app.lock" ] && break; sleep 0.1; done
first=$(cat "$state/app.lock")

check() {
    sleep 2
    local now
    now=$(pgrep -x Easel | tr '\n' ' ')
    if [ "$now" != "$first " ]; then echo "FAIL $1: running $now, not only $first"; exit 1; fi
    echo "ok   $1"
}
open -g "${env[@]}" "$app" 2>/dev/null || true;                check "opened again"
open -g -n "${env[@]}" "$app" 2>/dev/null || true;             check "opened with -n"
open -g -n "${env[@]}" "$copy/Easel.app" 2>/dev/null || true;  check "a copy from another folder"
EASEL_DRIVE="$dir/second" DYLD_INSERT_LIBRARIES="$driver" "$app/Contents/MacOS/Easel" 2>/dev/null & wait $! || true
check "started from a shell"

kill "$first"
for _ in $(seq 30); do pgrep -x Easel >/dev/null || break; sleep 0.1; done
$drive start "$app" >/dev/null
sleep 2
second=$(pgrep -x Easel)
if [ -z "$second" ] || [ "$(cat "$state/app.lock")" != "$second" ]; then echo "FAIL the next start"; exit 1; fi
echo "ok   starts again once the first is gone"
