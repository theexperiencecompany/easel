#!/bin/bash
# A hand on a design in use: random pans, pinches, flicks and pauses with the pointer on it, while every frame of the window is looked at.
# The design has to stay in its ring, and every movement has to arrive. Fails when it leaves the ring once, a movement is lost, or the app freezes.
#   hand.sh <project> <frame> [seed] [another frame to run beside it]     for a design at least twice as high as wide
set -euo pipefail
cd "$(dirname "$0")/../.."
export DRIVE_DIR="${DRIVE_DIR:-$PWD/.tmp/app/drive}" EASEL_DIR="${EASEL_DIR:-$HOME/.easel-test}"
drive=app/tests/drive.sh log="$DRIVE_DIR/err.log"
send() { WAIT=$1 bash "$drive" send "${@:2}"; }
echo "$1" > "$EASEL_DIR/open"
bash "$drive" start "${APP:-build/Easel.app}" > /dev/null
sleep 4
send 0.5 key-window
[ -z "${4:-}" ] || send 2.5 "js window.easelPicked('$4')"
send 2.5 "js window.easelPicked('$2')"
send 0.5 "js (()=>{const f=document.getElementById('frame-$2'),d=f.contentDocument,m=d.createElement('div'),c=document.createElement('style');m.style.cssText='position:fixed;inset:12%;background:#f0f;z-index:2147483647;pointer-events:none';d.documentElement.append(m);c.textContent='.comment{opacity:0!important}.world iframe{background:transparent!important}';document.head.append(c);return ['at',f.style.left,f.style.top,f.style.width,f.style.height].join(' ').replaceAll('px','')})()"
at=$(sed -n 's/^js at //p' "$log" | tail -1)
python3 - "${3:-1}" $at > "$DRIVE_DIR/hand.txt" <<'P'
import random, sys
random.seed(int(sys.argv[1]))
x, y, w, h = map(float, sys.argv[2:6])
zoom = min(.6, 520 / h)
print(f'0.9 look-at {756 - zoom * (x + w / 2)} {480 - zoom * (y + h / 2)} {zoom}')
for n in range(24):
    steps, ms, z, px, py = [], 0, 0, 0, 0
    while ms < 1100:
        kind, t = random.choice('ppwwf' if n % 3 == 0 else 'ppzzbwwf'), random.choice([60, 100, 160, 250])
        if kind == 'p':
            dx, dy = random.randint(-90, 90), random.randint(-50, 50)
            if abs(px + dx) > 160 or abs(py + dy) > 70: dx, dy = -px, -py
            px, py = px + dx, py + dy
            steps += ['p', dx, dy, t]
        elif kind in 'zb':
            d = random.choice([-.35, -.2, .2, .3])
            if not -.6 < z + d < .3: d = -d
            z += d
            steps += ['z', d, t] if kind == 'z' else ['b', 0, 0, d, t]
        elif kind == 'w':
            # Around the moment at which the canvas counts as still, and the one after it, at which its page shows itself in the new place.
            t = random.choice([20, 60, 95, 110, 130, 150, 165, 175, 185, 195, 210])
            steps += ['w', t]
        else:
            dx = random.choice([-12, 12])
            if abs(px + dx * 3.5) > 160: continue
            px, t = px + dx * 3.5, 830
            steps += ['f', dx, 0]
        ms += t
    print(f'{ms / 1000 + .75:.2f} play 756 480 {n}', *steps)
P
start=$(head -1 "$DRIVE_DIR/hand.txt" | cut -d' ' -f2-)
tail -n +2 "$DRIVE_DIR/hand.txt" | while read -r wait line; do
    send 0.9 "$start" < /dev/null
    send "$wait" "$line" < /dev/null
done
bash "$drive" stop
asked=$(($(wc -l < "$DRIVE_DIR/hand.txt") - 1))
# The last one or two may still be counted when it is stopped. More than that, and the app stopped answering.
grep "^play" "$log" | awk -v asked="$asked" '{ looks += $3; if ($8 + 0 > worst) worst = $8 + 0; if ($8 + 0 > 4) bad++; if (/ LOST/) lost++ }
    END { print NR " sequences, " looks + 0 " looks, " bad + 0 " left the ring, at most " worst + 0 " points, " lost + 0 " movements lost"; if (NR < asked - 2) print "It stopped answering after " NR " of " asked; exit NR < asked - 2 || looks < 500 || bad + lost > 0 }'
