#!/bin/sh
set -eu

app=$1
version=$2
executable="$app/Contents/MacOS/prep-vibe"
plist="$app/Contents/Info.plist"

test "$(plutil -extract CFBundleIdentifier raw "$plist")" = com.johannesklauss.prepvibe
test "$(lipo -archs "$executable")" = arm64
test "$(plutil -extract LSMinimumSystemVersion raw "$plist")" = 26.0
test "$(xcrun vtool -show-build "$executable" | awk '$1 == "minos" { print $2 }')" = 26.0
test "$(plutil -extract CFBundleShortVersionString raw "$plist")" = "$version"
codesign --verify --deep --strict --verbose=2 "$app"
codesign --display --verbose=2 "$app" 2>&1 | grep -Fx 'Signature=adhoc'
if LC_ALL=C grep -aE 'PREP_VIBE_NATIVE_TEST_DIR|emit_test_go_command|tauri_plugin_wdio_webdriver' "$executable" >/dev/null; then
  echo "Native test controls were found in the release executable." >&2
  exit 1
fi

printf 'Verified Prep Vibe %s for arm64, macOS 26.0, with an ad-hoc signature and native test controls disabled.\n' "$version"
