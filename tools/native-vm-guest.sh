#!/bin/sh
set -eu

mode=$1
shift
share="/Volumes/My Shared Files"
artifacts="$share/artifacts"
workspace="$HOME/prep-vibe-native"
source_dir="$workspace/source"
tools="$workspace/toolchains"

export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/opt/homebrew/sbin:$PATH"
export PREP_VIBE_NATIVE_ARTIFACTS="$artifacts"
export CI=true

sync_source() (
  incoming=$(mktemp -d "$workspace/source.XXXXXXXX")
  trap 'rm -rf "$incoming"' EXIT
  tar -xf "$share/source/source.tar" -C "$incoming"
  # Give changed files a guest-side mtime so Cargo invalidates older build outputs.
  rsync -a --checksum --no-times --omit-dir-times --delete \
    --exclude=/.git/ --exclude=/node_modules/ --exclude=/dist/ \
    --exclude=/src-tauri/target/ --exclude=/src-tauri/gen/ --exclude=/.vite-hooks/_/ \
    "$incoming/" "$source_dir/"
  if [ ! -d "$source_dir/.git" ]; then
    git init --quiet "$source_dir"
  fi
)

install_node() (
  downloads=$(mktemp -d "$tools/node.XXXXXXXX")
  trap 'rm -rf "$downloads"' EXIT
  cd "$downloads"
  archive="node-v$node_version-darwin-arm64.tar.gz"
  curl -fsSLO "https://nodejs.org/dist/v$node_version/$archive"
  curl -fsSLO "https://nodejs.org/dist/v$node_version/SHASUMS256.txt"
  awk -v file="$archive" '$2 == file' SHASUMS256.txt | shasum -a 256 -c -
  tar -xzf "$archive"
  mv "node-v$node_version-darwin-arm64" "$node_dir"
)

select_toolchains() {
  node_version=$(cat .node-version)
  node_dir="$tools/node-$node_version"
  if [ ! -x "$node_dir/bin/node" ]; then
    install_node
  fi
  export PATH="$node_dir/bin:$PATH"
  pnpm_version=$(node -p 'require("./package.json").packageManager.split("@")[1]')
  pnpm_dir="$tools/pnpm-$pnpm_version"
  if [ ! -x "$pnpm_dir/bin/pnpm" ]; then
    npm install --global --prefix "$pnpm_dir" --ignore-scripts --no-audit --no-fund "pnpm@$pnpm_version"
  fi
  export PATH="$pnpm_dir/bin:$PATH"
  if ! command -v rustup >/dev/null; then
    installer=$(mktemp "$tools/rustup.XXXXXXXX")
    curl -fsSL https://sh.rustup.rs -o "$installer"
    sh "$installer" -y --profile minimal --default-toolchain none --no-modify-path
    rm -f "$installer"
  fi
}

if [ "$mode" != exec ]; then
  sw_vers
  sdk=$(xcrun --sdk macosx --show-sdk-version)
  if [ "$(uname -m)" != arm64 ] || [ "$(sw_vers -productVersion | cut -d. -f1)" != 26 ] || [ "${sdk%%.*}" -lt 26 ]; then
    echo "The guest requires arm64 macOS 26 with SDK 26 or newer." >&2
    exit 1
  fi
  printf 'macOS SDK %s\n' "$sdk"
  mkdir -p "$source_dir" "$tools"
  sync_source
fi

cd "$source_dir"
select_toolchains

if [ "$mode" != exec ]; then
  pnpm install --frozen-lockfile
  rustup toolchain install --no-self-update --no-update
  touch "$artifacts/.ready"
fi

case "$mode" in
  setup)
    node tools/native-vm-capture.mjs screenshot "$artifacts/desktop.png"
    echo "Recording a setup clip. Approve Screen Recording in the guest if prompted."
    if ! node tools/native-vm-capture.mjs record "$artifacts/desktop.mov" 30; then
      echo "Guest recording did not finish. Check for a Screen Recording prompt inside the VM." >&2
      exit 1
    fi
    ;;
  check) exec sh tools/check-native.sh ;;
  test) exec sh tools/check-native.sh --test-only "$@" ;;
  app)
    APPLE_SIGNING_IDENTITY=- pnpm exec tauri build --target aarch64-apple-darwin --bundles app -- --locked
    exec open -W -n "src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Prep Vibe.app"
    ;;
  run|exec) exec "$@" ;;
esac
