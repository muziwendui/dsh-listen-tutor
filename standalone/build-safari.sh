#!/bin/bash
# Build a local development app. Does not launch it or enable the extension.
# Xcode may register the build product with Launch Services.
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PROJECT_ROOT="$ROOT/safari"
PROJECT="$PROJECT_ROOT/Listen Tutor/Listen Tutor.xcodeproj"
DERIVED="$ROOT/build"
if [[ "$(uname -s)" != Darwin ]]; then
  printf '%s\n' 'Safari packaging requires macOS and full Xcode.' >&2
  exit 1
fi
if [[ ! -f "$ROOT/extension/manifest.json" ]]; then
  printf '%s\n' 'Missing extension/manifest.json.' >&2
  exit 1
fi
xcrun --find safari-web-extension-converter >/dev/null
xcrun --find xcodebuild >/dev/null
if [[ ! -d "$PROJECT" ]]; then
  if [[ -e "$PROJECT_ROOT" ]]; then
    printf 'Refusing to replace an existing project directory: %s\n' "$PROJECT_ROOT" >&2
    printf '%s\n' 'Inspect it manually before regenerating. No files were removed.' >&2
    exit 1
  fi
  xcrun safari-web-extension-converter "$ROOT/extension" \
    --project-location "$PROJECT_ROOT" \
    --app-name 'Listen Tutor' \
    --bundle-identifier org.listen-tutor.safari \
    --swift --macos-only --no-open --no-prompt
  # Xcode 27.2's converter gives the containing app a mismatched default ID.
  # Normalize only its exact generated default, never rewrite a user's custom ID.
  for GENERATED in "$PROJECT/project.xcproj" "$PROJECT/project.pbxproj"; do
    if [[ -f "$GENERATED" ]]; then
      /usr/bin/perl -pi -e 's/(?<![A-Za-z0-9_.-])org\.listen-tutor\.Listen-Tutor(?![A-Za-z0-9_.-])/org.listen-tutor.safari/g' "$GENERATED"
    fi
  done
fi
if [[ ! -d "$PROJECT" ]]; then
  printf 'Converter did not create the expected project: %s\n' "$PROJECT" >&2
  exit 1
fi
xcodebuild -project "$PROJECT" -scheme 'Listen Tutor' \
  -configuration Debug -destination 'platform=macOS' \
  -derivedDataPath "$DERIVED" \
  CODE_SIGNING_ALLOWED=NO build
printf '\nDevelopment build: %s\n' "$DERIVED/Build/Products/Debug/Listen Tutor.app"
printf '%s\n' 'This unsigned build is for compilation verification, not a signed installer.'
printf 'To sign and run locally, open: %s\n' "$PROJECT"
