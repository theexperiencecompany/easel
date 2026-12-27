#!/bin/bash
# Makes build/Easel.app. BLOOD names the compiler when it is not the installed one.
set -euo pipefail
cd "$(dirname "$0")/.."
blood="${BLOOD:-$HOME/.blood/bin/blood}"
app=build/Easel.app
work=build/app
mkdir -p "$work"

"$blood" build easel.app.main -o "$work/Easel"

# Put together beside the old one and swapped in, so an app that is running keeps its own files.
new="$work/Easel.app"
rm -rf "$new"
mkdir -p "$new/Contents/MacOS" "$new/Contents/Resources"
cp app/Info.plist "$new/Contents/Info.plist"
cp "$work/Easel" "$new/Contents/MacOS/Easel"
# Made from app/icon/Easel.icon, which Icon Composer opens. Compiling it takes all of Xcode, so the result is kept here too:
#   xcrun actool app/icon/Easel.icon --compile app/icon --app-icon Easel --platform macosx --minimum-deployment-target 26.0 --output-partial-info-plist /dev/null
cp app/icon/Assets.car app/icon/Easel.icns "$new/Contents/Resources/"
codesign --force --sign - "$new" 2>/dev/null
rm -rf "$app"
mv "$new" "$app"
echo "$PWD/$app"
