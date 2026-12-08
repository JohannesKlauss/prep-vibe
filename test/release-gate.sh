#!/bin/sh
set -eu

gate="$(cd "$(dirname "$0")/.." && pwd)/tools/check-release-tag.sh"

# A Git hook can export the calling worktree's Git directory and index.
for variable in $(git rev-parse --local-env-vars); do
  unset "$variable"
done

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT

cd "$fixture"
git init -q
git -c user.name=Fixture -c user.email=fixture@example.com commit -q --allow-empty -m Main
main_commit=$(git rev-parse HEAD)
git update-ref refs/remotes/origin/main "$main_commit"
git -c user.name=Fixture -c user.email=fixture@example.com tag -am Release v1.2.3
git -c user.name=Fixture -c user.email=fixture@example.com commit -q --allow-empty -m Branch
branch_commit=$(git rev-parse HEAD)
git tag v1.2.4
git tag v1.2.5 "$main_commit"
git tag v1.2 "$main_commit"

# Stand in for GitHub Actions while keeping all Git tag and ancestry checks real.
cat > gh <<'EOF'
#!/bin/sh
case "$*" in
  *"repos/prep-vibe/fixture/actions/workflows/checks.yml/runs"*"head_sha=$main_commit"*'branch=main'*'event=push'*'.conclusion == "success"'*)
    if [ "$checks" = missing ]; then exit 0; fi
    printf '123/attempts/1\n'
    ;;
  *"repos/prep-vibe/fixture/actions/runs/123/attempts/1/jobs"*'.name == "Frontend (Linux)" and .conclusion == "success"'*)
    if [ "$checks" = passed ]; then printf 'https://example.com/check\n'; fi
    ;;
  *)
    echo "Unexpected GitHub request: $*" >&2
    exit 1
    ;;
esac
EOF
chmod +x gh
export PATH="$fixture:$PATH" main_commit GITHUB_REPOSITORY=prep-vibe/fixture
export GITHUB_OUTPUT="$fixture/outputs" GITHUB_STEP_SUMMARY="$fixture/summary"

reject() {
  expected=$1
  shift
  : > "$GITHUB_OUTPUT"
  if output=$("$@" sh "$gate" 2>&1); then
    echo "Release unexpectedly passed: $*" >&2
    exit 1
  fi
  if ! printf '%s\n' "$output" | grep -F "$expected"; then
    printf 'Expected "%s", got:\n%s\n' "$expected" "$output" >&2
    exit 1
  fi
  test ! -s "$GITHUB_OUTPUT"
}

reject 'Commit is outside main' env RELEASE_TAG=v1.2.4 GITHUB_SHA="$branch_commit" checks=passed
reject 'Checks did not pass' env RELEASE_TAG=v1.2.5 GITHUB_SHA="$main_commit" checks=missing
reject 'Frontend (Linux) did not pass' env RELEASE_TAG=v1.2.5 GITHUB_SHA="$main_commit" checks=skipped
reject 'Tag differs from the push commit' env RELEASE_TAG=v1.2.5 GITHUB_SHA="$branch_commit" checks=passed
reject 'Expected a version tag' env RELEASE_TAG=v1.2 GITHUB_SHA="$main_commit" checks=passed

RELEASE_TAG=v1.2.3 GITHUB_SHA="$(git rev-parse v1.2.3)" checks=passed sh "$gate"
grep -Fx "sha=$main_commit" "$GITHUB_OUTPUT"
