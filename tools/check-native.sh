#!/bin/sh
set -eu

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo "Native checks require an Apple Silicon Mac running macOS 26 with a macOS 26 or newer SDK." >&2
  exit 1
fi

macos_version=$(sw_vers -productVersion)
sdk_version=$(xcrun --show-sdk-version)
if [ "${macos_version%%.*}" != 26 ] || [ "${sdk_version%%.*}" -lt 26 ]; then
  echo "Native checks require macOS 26 and a macOS 26 or newer SDK (found macOS $macos_version, SDK $sdk_version)." >&2
  exit 1
fi

if [ "${1:-}" = --test-only ]; then
  shift
else
  sw_vers
  xcrun --show-sdk-version
  pnpm check:native
  cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
  cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets
  cargo test --manifest-path src-tauri/Cargo.toml --locked
  cargo test --manifest-path src-tauri/Cargo.toml --locked --features release-updater updater::
  APPLE_SIGNING_IDENTITY=- pnpm exec tauri build --target aarch64-apple-darwin --bundles app -- --locked
fi

APPLE_SIGNING_IDENTITY=- pnpm exec tauri build --target aarch64-apple-darwin --bundles app --config src-tauri/tauri.native-test.conf.json --features native-test -- --locked
pnpm exec wdio run test/native/wdio.conf.mjs "$@"
