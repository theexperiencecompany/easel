#!/bin/bash
# Makes build/Easel.app. BLOOD names the compiler when it is not the installed one.
set -euo pipefail
cd "$(dirname "$0")/.."
blood="${BLOOD:-$HOME/.blood/bin/blood}"
app=build/Easel.app
work=build/app
mkdir -p "$work"

"$blood" build easel.app.main -o "$work/Easel"

if [ ! -f "$work/Easel.icns" ] || [ app/icon.m -nt "$work/Easel.icns" ]; then
    clang -fobjc-arc app/icon.m -framework AppKit -o "$work/icon"
    "$work/icon" "$work/Easel.iconset"
    iconutil -c icns "$work/Easel.iconset" -o "$work/Easel.icns"
fi

# Put together beside the old one and swapped in, so an app that is running keeps its own files.
new="$work/Easel.app"
rm -rf "$new"
mkdir -p "$new/Contents/MacOS" "$new/Contents/Resources"
cp app/Info.plist "$new/Contents/Info.plist"
cp "$work/Easel" "$new/Contents/MacOS/Easel"
cp "$work/Easel.icns" "$new/Contents/Resources/Easel.icns"
codesign --force --sign - "$new" 2>/dev/null
rm -rf "$app"
mv "$new" "$app"
echo "$PWD/$app"
