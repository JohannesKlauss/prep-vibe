#!/bin/sh
set -eu

archive=$1
output=$2
version=${RELEASE_TAG#v}
asset="Prep-Vibe-$RELEASE_TAG-arm64.app.tar.gz"
asset_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases/download/$RELEASE_TAG/$asset"

test -s "$archive"
test -s "$archive.sig"
mkdir -p "$output"
cp "$archive" "$output/$asset"
cp "$archive.sig" "$output/$asset.sig"
jq -n --arg version "$version" --arg url "$asset_url" --rawfile signature "$archive.sig" \
  '{version: $version, platforms: {"darwin-aarch64": {url: $url, signature: $signature}}}' \
  > "$output/latest.json"
