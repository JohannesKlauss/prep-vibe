#!/usr/bin/env bash
set -euo pipefail

releases="repos/$GITHUB_REPOSITORY/releases"
version=${RELEASE_TAG#v}
dmg="Prep-Vibe-$RELEASE_TAG-arm64.dmg"
archive="Prep-Vibe-$RELEASE_TAG-arm64.app.tar.gz"
assets=("$dmg" "$archive" "$archive.sig" latest.json)
releases_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases"

require_verified_tag() {
  local live_sha
  live_sha=$(gh api "repos/$GITHUB_REPOSITORY/commits/refs/tags/$RELEASE_TAG" --jq .sha)
  if [[ "$live_sha" != "$RELEASE_SHA" ]]; then
    echo "Tag no longer points at the verified commit." >&2
    exit 1
  fi
}

for asset in "${assets[@]}"; do
  test -s "release/$asset"
done
jq -e --arg version "$version" --arg url "$releases_url/download/$RELEASE_TAG/$archive" \
  --rawfile signature "release/$archive.sig" \
  '. == {version: $version, platforms: {"darwin-aarch64": {url: $url, signature: $signature}}}' \
  release/latest.json > /dev/null

run_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
printf -- '- Version: %s\n- Commit: `%s`\n- Runner image: %s\n- macOS SDK: %s\n- [Build and verification run](%s)\n' \
  "$RELEASE_TAG" "$RELEASE_SHA" "$RUNNER_IMAGE" "$MACOS_SDK" "$run_url" > build-evidence.md

require_verified_tag
listed_stable_tags=$(gh api --paginate "$releases" --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name')
newest_tag=$(printf '%s\n' "$RELEASE_TAG" "$listed_stable_tags" |
  awk '/^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/' | sort -V | tail -n 1)
make_latest=false
if [[ "$RELEASE_TAG" == "$newest_tag" ]]; then
  make_latest=true
fi

draft=$(gh api --method POST "$releases" -f tag_name="$RELEASE_TAG" \
  -f target_commitish="$RELEASE_SHA" -f name="Prep Vibe $RELEASE_TAG" \
  -F draft=true -F generate_release_notes=true -F body=@build-evidence.md)
draft_id=$(jq -er '.id' <<< "$draft")
cleanup_draft() {
  # The response can fail after GitHub has already published the release.
  if [[ "$(gh api "$releases/$draft_id" --jq .draft)" == true ]]; then
    gh api --method DELETE --silent "$releases/$draft_id"
  fi
}
trap cleanup_draft EXIT

upload_url=$(jq -er '.upload_url | split("{")[0]' <<< "$draft")
for asset in "${assets[@]}"; do
  curl --fail-with-body --silent --show-error \
    --header "Authorization: Bearer $GH_TOKEN" --header 'Content-Type: application/octet-stream' \
    --data-binary "@release/$asset" "$upload_url?name=$asset" > /dev/null
done

remote_assets=$(gh api "$releases/$draft_id/assets")
jq -e 'length == 4' <<< "$remote_assets" > /dev/null
for asset in "${assets[@]}"; do
  digest=$(sha256sum "release/$asset" | awk '{ print "sha256:" $1 }')
  jq -e --arg name "$asset" --arg digest "$digest" \
    '[.[] | select(.state == "uploaded" and .name == $name and .digest == $digest)] | length == 1' \
    <<< "$remote_assets" > /dev/null
done

require_verified_tag
published=$(gh api --method PATCH "$releases/$draft_id" -F draft=false -f make_latest="$make_latest")
trap - EXIT

curl --fail --silent --show-error --location --retry 4 --retry-all-errors --max-time 20 \
  "$releases_url/download/$RELEASE_TAG/latest.json" > published-latest.json
cmp release/latest.json published-latest.json
if [[ "$make_latest" == true ]]; then
  # The public alias can briefly serve the previous release after publication.
  for attempt in 1 2 3 4 5; do
    if curl --fail --silent --show-error --location --max-time 20 \
      "$releases_url/latest/download/latest.json" > published-latest.json &&
      cmp -s release/latest.json published-latest.json; then
      break
    fi
    sleep 2
  done
  cmp release/latest.json published-latest.json
fi

url=$(jq -er '.html_url' <<< "$published")
download_url=$(jq -er --arg name "$dmg" '.assets[] | select(.name == $name) | .browser_download_url' <<< "$published")
printf '[Release](%s) · [Download arm64 DMG](%s)\n' "$url" "$download_url" >> "$GITHUB_STEP_SUMMARY"
