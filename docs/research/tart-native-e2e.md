# Tart for native macOS tests

Tart's `--no-graphics` mode prohibits host app activation while the guest retains its virtual display. Prep Vibe's bundled test app can keep its native window active inside that display. The WKWebView suite needs this for selection updates. [Tart run loop](https://github.com/openai/tart/blob/2.42.0/Sources/tart/Commands/Run.swift#L626-L635) · [Tart VM graphics](https://github.com/openai/tart/blob/2.42.0/Sources/tart/VM.swift#L322-L326) · [Prep Vibe window setup](../../src-tauri/src/main.rs#L619-L630)

The Tahoe base image provides a graphical login and the Tart Guest Agent. The repo can use Apple's Command Line Tools for the native SDK. The base image download was about 25 GiB. Cirrus Labs disables SIP in its prebuilt base, so checks that depend on default security settings need a guest built from an Apple restore image. [Tart setup](https://tart.run/quick-start/) · [Guest Agent launchd setup](https://github.com/openai/tart-guest-agent#macos) · [Base image build](https://github.com/cirruslabs/macos-image-templates/blob/main/.github/workflows/base.yml) · [Apple Command Line Tools](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools)

Guest screen capture includes native menus and dialogs. WebdriverIO screenshots cover the embedded WKWebView. Tart also exposes an experimental virtual-display VNC server for tool-driven capture. With `--no-graphics` it can print the VNC endpoint without opening a host viewer. [Apple capture permissions](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos) · [WebdriverIO capture scope](https://github.com/webdriverio/desktop-mobile/blob/main/docs/visual-testing.md#tauri-provider-notes) · [Tart VNC source](https://github.com/openai/tart/blob/2.42.0/Sources/tart/Commands/Run.swift#L541-L548)

## Local verification

- Tart 2.42.0 ran macOS 26.6.2 with SDK 26.5 on an Apple Silicon Mac. All 39 WKWebView tests passed in the guest, and host foreground samples showed neither Tart nor the native test app.
- A separate worktree queued for the same VM and launched the regular bundle. Native input selected a synthetic campaign in the folder picker and opened a note.
- The guest produced a PNG and a playable H.264 recording for the full suite. Screenshot and timed recording commands also worked in the regular app session. The initial screen capture prompt was approved inside the guest, and capture worked after restart.

Use the [shared VM workflow](../agents/native-vm.md) for the current setup, commands and troubleshooting.
