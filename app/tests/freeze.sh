#!/bin/bash
# The app and its drawing thread change the same layers. Here the canvas starts again in the very moment its page shows itself in the new place,
# with that moment made longer, so that two who wait for each other are found at once and not once a day. Fails when the app stops answering.
#   freeze.sh <project> <frame> [rounds]
set -uo pipefail
cd "$(dirname "$0")/../.."
export DRIVE_DIR="${DRIVE_DIR:-$PWD/.tmp/app/drive}" EASEL_DIR="${EASEL_DIR:-$HOME/.easel-test}"
drive=app/tests/drive.sh log="$DRIVE_DIR/err.log"
send() { WAIT=$1 bash "$drive" send "${@:2}" < /dev/null; }
echo "$1" > "$EASEL_DIR/open"
bash "$drive" start "${APP:-build/Easel.app}" > /dev/null || exit 1
trap 'pkill -9 -x EaselTest' EXIT
sleep 4
send 0.5 key-window
send 2.5 "js window.easelPicked('$2')"
send 0.2 "widen 5"
for round in $(seq "${3:-6}"); do
    send 7.4 "hand 756 480 $(python3 -c "
import random
random.seed($round)
for _ in range(12):
    d = random.choice([-1, 1])
    print('p', 60 * d, 15 * d, 130, 'w', random.randint(112, 160), 'p', -60 * d, -15 * d, 130, 'w', random.randint(112, 160), end=' ')")"
    send 0.1 "js 'round $round'"
    for _ in $(seq 40); do grep -q "round $round$" "$log" && continue 2; sleep 0.1; done
    sample "$(pgrep -x EaselTest)" 1 -file "$DRIVE_DIR/frozen.txt" > /dev/null 2>&1
    echo "It stopped answering in round $round: $DRIVE_DIR/frozen.txt"
    exit 1
done
met=$(grep -c "^turn in a movement" "$log")
echo "It answered after each of ${3:-6} rounds. $met times the page turned in the middle of a movement"
[ "$met" -gt 9 ]
