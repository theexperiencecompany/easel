#!/bin/bash
# A person who clicks, types, moves and changes their mind at random, beside an agent that never stops working. After each act all that has to be true is checked.
# Best on another Mac: it takes about a minute for 90 acts, and makes the Mac busy.
#   monkey.sh <worktree with a web app> <acts> <seed> [more seeds]
set -uo pipefail
cd "$(dirname "$0")/../.."
export DRIVE_DIR="${DRIVE_DIR:-$PWD/.tmp/app/drive}" EASEL_DIR="${EASEL_DIR:-$HOME/.easel-test}" EASEL_PORT="${EASEL_PORT:-4877}"
root=$1 acts=$2 folder="$1/.easel/monkey" easel="$PWD/build/easel" failed=0
shift 2
quit() { pkill -x EaselTest; for pid in $(lsof -tiTCP:"$EASEL_PORT" -sTCP:LISTEN); do kill "$pid"; done; sleep 1; }
trap quit EXIT
if [ ! -d "$folder" ]; then
    (cd "$root" && "$easel" new Monkey) > /dev/null || exit 1
    cp app/tests/monkey/*.tsx "$folder/"
    (cd "$root" && "$easel" add plain grabs dialog list -p monkey --section One && "$easel" add ticks crash heavy tall -p monkey --section Two) > /dev/null || exit 1
fi
id=$(cd "$EASEL_DIR/projects" && ls monkey-*.json | head -1) id=${id%.json}
for seed in "$@"; do
    quit
    rm -f "$folder/comments.json"
    echo "{\"tabs\":[\"$id\"],\"active\":\"$id\",\"sidebar\":false,\"sections\":false}" > "$EASEL_DIR/app.json"
    bash app/tests/drive.sh start build/Easel.app > /dev/null || exit 1
    for _ in $(seq 60); do grep -q "launch page" "$DRIVE_DIR/err.log" && break; sleep 0.5; done
    sleep 2
    python3 app/tests/monkey/monkey.py "$id" "$folder" "$seed" "$acts" || failed=1
done
exit $failed
