#!/bin/bash
# Builds Easel from this folder and puts the `easel` command on this machine. Run it again after an update.
# EASEL_DIR moves ~/.easel, EASEL_BIN_DIR moves ~/.local/bin and EASEL_APPS_DIR moves /Applications.
set -euo pipefail
cd "$(dirname "$0")"
here="$(pwd -P)"
state="${EASEL_DIR:-$HOME/.easel}"
bin="${EASEL_BIN_DIR:-$HOME/.local/bin}"
apps="${EASEL_APPS_DIR:-/Applications}"
link="$bin/easel"
blood="${BLOOD:-$HOME/.blood/bin/blood}"

stop() { echo "install.sh: $1" >&2; exit 1; }

[ -x "$blood" ] || stop "Blood is missing at $blood. Install it from https://github.com/anomalyco/blood, or set BLOOD to where it is."
command -v node >/dev/null || stop "Node is missing. Install Node 24 or newer."
node="$(node -p process.execPath)"
[ "$("$node" -p 'process.versions.node.split(".")[0]')" -ge 24 ] || stop "Node $("$node" --version) is too old. Install Node 24 or newer."

# Ours is a link into this folder, or into the folder an earlier install recorded.
if [ -e "$link" ] || [ -L "$link" ]; then
    target="$(readlink "$link" || true)"
    if [ "$target" != "$here/build/easel" ] && { [ ! -f "$state/home" ] || [ "$target" != "$(cat "$state/home")/build/easel" ]; }; then
        stop "$link is something else, so it was left alone. Move it away, or set EASEL_BIN_DIR to another folder on PATH."
    fi
fi

mkdir -p build "$state" "$bin"
npm ci --no-audit --no-fund
npm run build
"$blood" build easel.cli.main -o build/easel
bash app/build.sh

# Swapped in whole, so an app that is open keeps its own files until it is opened again.
mkdir -p "$apps"
rm -rf "$apps/.Easel.new"
ditto build/Easel.app "$apps/.Easel.new"
rm -rf "$apps/Easel.app"
mv "$apps/.Easel.new" "$apps/Easel.app"
echo "$apps/Easel.app" > "$state/installed"
echo "$here" > "$state/home"
echo "$node" > "$state/node"
ln -sfn "$here/build/easel" "$link"

# A server that is running keeps the old code. Open pages connect to the new one by themselves.
port="${EASEL_PORT:-4777}"
for pid in $(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true); do
    case "$(ps -o command= -p "$pid")" in
        */build/easel\ serve)
            kill "$pid"
            # One that ended stays listed until whoever started it asks, and an agent that waits never does.
            while case "$(ps -o stat= -p "$pid")" in ""|Z*) false ;; esac; do sleep 0.05; done
            EASEL_DIR="$state" EASEL_PORT="$port" nohup "$here/build/easel" serve >> "$state/server.log" 2>&1 < /dev/null &
            ;;
    esac
done

# So that saying "Easel" is enough: agents read these folders for what they can do. Codex, Cursor and others share the first.
for skills in "$HOME/.agents/skills" "$HOME/.claude/skills"; do
    [ -z "${EASEL_NO_SKILL:-}" ] && [ -d "$(dirname "$skills")" ] || continue
    mkdir -p "$skills"
    if [ -e "$skills/easel" ] && [ ! -L "$skills/easel" ]; then echo "$skills/easel is something else, so it was left alone."; else ln -sfn "$here/skills/easel" "$skills/easel"; fi
done

echo "Installed. In a codebase, tell your agent to use Easel, or run: easel guide"
case ":$PATH:" in *":$bin:"*) ;; *) echo "$bin is not on PATH yet. Add it to use the easel command." ;; esac
