#!/bin/bash
# Offline local build for Safari temporary extension and Apple silicon helper.
set -euo pipefail
cd "$(dirname "$0")"
version=$(plutil -extract version raw extension/manifest.json)
mkdir -p dist build
node --test tests/*.test.mjs
node tests/check.mjs
bash native-voice/test.sh
bash native-voice/build.sh
stage=$(mktemp -d "$PWD/build/package.XXXXXX")
extension="listen-tutor-safari-$version.zip"
helper='Listen Tutor Voice.app'
(cd extension && zip -q -X "$stage/$extension" manifest.json *.js *.css options.html)
unzip -tq "$stage/$extension"
ditto "native-voice/build/$helper" "$stage/$helper"
cp USER-GUIDE.md "$stage/使用说明.md"
cp ../LICENSE "$stage/"
codesign --verify --strict "$stage/$helper"
cp "$stage/$extension" dist/
ditto -c -k --norsrc "$stage" "dist/listen-tutor-$version-mac.zip"
unzip -tq "dist/listen-tutor-$version-mac.zip"
