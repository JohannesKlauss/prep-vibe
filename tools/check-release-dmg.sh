#!/bin/sh
set -eu

dmg=$1
version=$2
mount=$(mktemp -d)
trap 'rmdir "$mount"' EXIT
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dmg"
trap 'hdiutil detach "$mount" && rmdir "$mount"' EXIT

app="$mount/Prep Vibe.app"
sh "$(dirname "$0")/check-release-app.sh" "$app" "$version"

if [ "$#" -eq 3 ]; then
  cmp "$app/Contents/MacOS/prep-vibe" "$3/Contents/MacOS/prep-vibe"
fi
