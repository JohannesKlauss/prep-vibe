# Prep Vibe

Prep Vibe opens a local campaign folder on macOS and opens its Markdown notes for editing from a grouped Notes Rail. Edits autosave to the original files, and Undo and Redo remain available after each save. Every managed Markdown note opens directly as Penguin-Flavoured Markdown (PFM) using the pinned mdsvex grammar. Opening a note preserves its file bytes, including any existing format comment. Use **File → Open Campaign Folder…** or **⌘O** to change folders. The app remembers the last folder and asks for a replacement if it becomes unavailable.

## Clean checkout

Install Node 24.23.0, pnpm 12.26.0, and rustup. The checked-in toolchain file provisions Rust 1.100.1, rustfmt, and Clippy. The native checks run on arm64 macOS 26 with Xcode or Command Line Tools and a macOS 26 or newer SDK.

On Linux, run these from the repository root.

```sh
npm install --global pnpm@12.26.0
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps --only-shell chromium
pnpm check:frontend
```

On macOS, install dependencies to enable the Vite+ pre-push hook. The hook runs the frontend checks, both app builds, and the WKWebView tests. Native validation runs in a shared headless Tart VM. Set up that VM once per Mac account, then run the checks from any worktree.

```sh
brew install openai/tools/tart
pnpm install --frozen-lockfile
pnpm exec playwright install --only-shell chromium
pnpm native:vm setup
pnpm check:native:all
```

See the [native VM workflow](docs/agents/native-vm.md) for installing Tart, launching the app and collecting screenshots and video.

The pre-commit hook runs `pnpm check:svelte-health` on all staged versions of tracked Svelte components. It runs rsvelte and reviews generated script-only views with the locally installed and authenticated `cs-mcp` server. Every finding fails the check. Reported paths and line numbers point to the original components; CodeScene does not review the template. Stage any fixes before rerunning it. This local check does not run in CI.

The check also limits a component to 500 physical lines and seven `$state` or `$state.raw` calls in its instance script. A trailing newline does not add a line; module scripts and `$state.snapshot` calls do not count toward the state limit.

Check hook installation with `pnpm exec vp hooks status`. If another hooks directory is configured, Vite+ preserves it. Resolve that conflict and enable the hook with `pnpm exec vp hooks enable`. The VM checks the current working tree, so commit the changes you intend to push and keep it clean. PR CI checks the Cargo dependency cooldown on Linux. Release CI runs the native suite directly on its dedicated macOS runner before packaging.

The seven-day cooldown applies to the complete npm and Cargo dependency graphs. The Cargo lockfile check must pass before compilation. The pinned Storybook release declares an optional Vite+ peer range that excludes Vite+ 1.8.0. The scoped override adds that exact version for Storybook 10.6.9. Chromium Storybook tests exercise the combination.

For #60, the owner approved an npm cooldown exception for `mdsvex`, `@mdsvex/parse` and `@mdsvex/render` at 1.2.0. All three pins meet the ordinary seven-day minimum by December 8, 2026 at 16:04 UTC.

The owner approved a temporary Cargo exception for #51 for the locked `pin-project-lite@0.2.19` after crates.io yanked the older compatible releases. The verifier still checks its publication time and yank status. The release meets the ordinary seven-day minimum on December 9, 2026 at 16:29:14 UTC.

## Installed walkthrough

For agent validation, build the ordinary app from the current worktree and keep the guest desktop available across app quits.

```sh
pnpm native:vm run -- /bin/sh -c '
  APPLE_SIGNING_IDENTITY=- pnpm exec tauri build --target aarch64-apple-darwin --bundles app -- --locked &&
  exec /usr/bin/caffeinate -i
'
```

Run the walkthrough inside that guest using the [shared VM workflow](docs/agents/native-vm.md).

Copy `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Prep Vibe.app` to Applications. Copy `test/fixtures/glass-station` into a temporary local folder twice so that the original fixture stays intact.

1. With the dev server stopped and networking disabled, open the app from Finder. Choose the first copy and open **Signal Under Glass** under **Sessions**.
2. With the note focused, use **File → Open Campaign Folder…** and cancel. Check the same note, window and keyboard focus.
3. Quit with **⌘Q** and relaunch from Finder. Check that the Notes Rail lists the last campaign.
4. Quit and move the remembered folder to a different path. Relaunch and use **Choose Folder…** to open the second copy.
5. Record the commit, app and macOS builds, Mac chip, SDK, fixture revision, and each outcome in the PR.

The separately bundled WKWebView test target uses a fresh Markdown fixture and isolated app data. The ordinary bundle uses the native folder chooser and has the embedded driver and fixture controls disabled.

## GitHub Releases

The maintainer chooses a `vMAJOR.MINOR.PATCH` tag and pushes it on a commit from `main` that contains the release workflow and has passed **Checks**. The workflow checks the tagged commit, runs the native suite, and builds the Apple Silicon DMG and its updater archive from the same app. The tag supplies the bundled app version. The workflow verifies the archive signature, assembles the DMG, archive, signature and `latest.json` on a draft, then publishes them together. The release notes record the commit, runner image, and macOS SDK.

Download the Apple Silicon DMG from [GitHub Releases](https://github.com/JohannesKlauss/prep-vibe/releases) for a first installation, to upgrade manually from `v0.0.1`, or to recover from a failed in-app installation. Mount it and drag **Prep Vibe** to Applications. If macOS blocks the first launch, use **Open Anyway** under **System Settings → Privacy & Security**. [#57](https://github.com/JohannesKlauss/prep-vibe/issues/57) tracks the first published DMG walkthrough.

In an updater-enabled build, Prep Vibe checks for a newer stable release after startup and downloads it automatically. Use **Prep Vibe → Check for Updates…** to check again. The ring around the download icon and its tooltip show progress while you work. The icon appears at the bottom right of the Notes Rail or in the title bar when the rail is closed. Once the download finishes, click the circular arrow to save open drafts, install the update, and restart. Prep Vibe then reopens the last accessible campaign.

Before tagging the first updater-enabled release, generate the updater key pair with `pnpm exec tauri signer generate --write-keys <private-key-path>`. Store the generated public key text in the Actions repository variable `TAURI_UPDATER_PUBLIC_KEY`. Store the private key text and its password in the Actions secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Keep a secure backup of the private key so future updates can use the same signing identity. Ordinary local builds and WebDriver tests work with no release keys.

For update release acceptance, manually install updater-enabled release A from its published DMG on Apple Silicon. Edit a note and create a linked note in a copy of the synthetic campaign. After release B is published, check for updates and let it download. Click the circular arrow with a final edit pending. Verify the app runs release B, reopens the same campaign, preserves all Markdown and links, and launches offline. Record both tags and asset links, commit SHAs, Mac chip, macOS build and results in [#49](https://github.com/JohannesKlauss/prep-vibe/issues/49).
