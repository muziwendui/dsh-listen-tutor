#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
app="build/Listen Tutor Voice.app"
mkdir -p "$app/Contents/MacOS"
cp Info.plist "$app/Contents/"
plutil -lint "$app/Contents/Info.plist"
xcrun swiftc -target arm64-apple-macosx27.0 -O -parse-as-library Sources/*.swift -o "$app/Contents/MacOS/ListenTutorVoice"
codesign --force --sign - --identifier org.listen-tutor.voice "$app"
codesign --verify --strict "$app"
