#!/bin/bash
# Pans, flicks and pinches the canvas of a running app (see drive.sh) for 5 s each and prints how the
# page's own meter saw it. The window may be behind others: `key-window` has it draw all the same.
set -euo pipefail
cd "$(dirname "$0")/../.."
drive=app/tests/drive.sh
for how in slow flick zoom; do
    WAIT=0 $drive send "$how 700 420 5"
    sleep 5.2
    WAIT=0.5 $drive send "js '$how ' + JSON.stringify(window.easelFrames())"
    $drive log 1
    sleep 1
done
