#!/bin/sh
set -eu

fail() {
  echo "$1" >&2
  exit 1
}

if ! printf '%s\n' "$RELEASE_TAG" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; then
  fail "Expected a version tag in the form vMAJOR.MINOR.PATCH: $RELEASE_TAG"
fi

commit=$(git rev-parse --verify "refs/tags/$RELEASE_TAG^{commit}")
event_commit=$(git rev-parse --verify "$GITHUB_SHA^{commit}")
if [ "$commit" != "$event_commit" ]; then
  fail "Tag differs from the push commit: $commit != $event_commit"
fi
if ! git merge-base --is-ancestor "$commit" refs/remotes/origin/main; then
  fail "Commit is outside main: $commit"
fi

run=$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/checks.yml/runs" \
  -f head_sha="$commit" -f branch=main -f event=push -F per_page=1 \
  --jq '.workflow_runs[0] | select(.conclusion == "success") | "\(.id)/attempts/\(.run_attempt)"')
if [ -z "$run" ]; then
  fail "Checks did not pass for main commit $commit"
fi

check_url=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run/jobs?per_page=100" \
  --jq '.jobs[] | select(.name == "Frontend (Linux)" and .conclusion == "success") | .html_url')
if [ -z "$check_url" ]; then
  fail "Frontend (Linux) did not pass for $commit"
fi

printf 'sha=%s\n' "$commit" >> "$GITHUB_OUTPUT"
printf 'Verified `%s` on main with [Frontend (Linux)](%s).\n' "$commit" "$check_url" >> "$GITHUB_STEP_SUMMARY"
