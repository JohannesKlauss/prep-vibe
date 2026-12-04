# Prep Vibe

Prep Vibe opens a local campaign folder on macOS and opens its Markdown notes for editing from a grouped Notes Rail. Edits autosave to the original files, and Undo and Redo remain available after each save. Unmarked notes ask whether to open as Penguin-Flavoured Markdown or import Obsidian Markdown. Import stages the conversion until the first edit saves. Use **File → Open Campaign Folder…** or **⌘O** to change folders. The app remembers the last folder and asks for a replacement if it becomes unavailable.

## Clean checkout

Install Node 24.23.0, pnpm 12.26.0, and rustup. The checked-in toolchain file provisions Rust 1.100.1, rustfmt, and Clippy. An Apple Silicon Mac running macOS 26 with Xcode or Command Line Tools and a macOS 26 or newer SDK is required for the native checks.

On Linux, run these from the repository root.

```sh
npm install --global pnpm@12.26.0
pnpm install --frozen-lockfile
pnpm exec vp check
pnpm check:lint-policy
pnpm exec svelte-check --tsconfig ./tsconfig.json
pnpm exec vitest run --project unit
pnpm exec playwright install --with-deps chromium
pnpm exec vitest run --project storybook
```

On macOS, install dependencies to enable the Vite+ pre-push hook. Every push runs the native checks, including both app builds and the WKWebView tests. Run the same checks manually with:

```sh
pnpm install --frozen-lockfile
pnpm check:native:all
```

Check hook installation with `pnpm exec vp hooks status`; if another hooks directory is configured, Vite+ preserves it and you must resolve that conflict and enable the hook with `pnpm exec vp hooks enable`. The hook requires an Apple Silicon Mac with macOS 26 and SDK 26 or newer, and checks the current working tree, so commit the changes you intend to push and keep it clean. Git hooks can be bypassed and do not run for server-side changes; native checks are no longer enforced by CI. The Linux CI job continues to check the Cargo dependency cooldown.

The seven-day cooldown applies to the complete npm and Cargo dependency graphs. The Cargo lockfile check must pass before compilation. The pinned Storybook release declares an optional Vite+ peer range that excludes Vite+ 1.8.0. The scoped override adds that exact version for Storybook 10.6.9. Chromium Storybook tests exercise the combination.

For #60, the owner approved an npm cooldown exception for `mdsvex`, `@mdsvex/parse` and `@mdsvex/render` at 1.2.0. All three pins meet the ordinary seven-day minimum by December 8, 2026 at 16:04 UTC.

The owner approved a temporary Cargo exception for #51 for the locked `pin-project-lite@0.2.19` after crates.io yanked the older compatible releases. The verifier still checks its publication time and yank status. The release meets the ordinary seven-day minimum on December 9, 2026 at 16:29:14 UTC.

## Installed walkthrough

Copy `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Prep Vibe.app` to Applications. Copy `test/fixtures/glass-station` into a temporary local folder twice so that the original fixture stays intact.

1. With the dev server stopped and networking disabled, open the app from Finder. Choose the first copy and open **Signal Under Glass** under **Sessions**.
2. With the note focused, use **File → Open Campaign Folder…** and cancel. Check the same note, window and keyboard focus.
3. Quit with **⌘Q** and relaunch from Finder. Check that the Notes Rail lists the last campaign.
4. Quit and move the remembered folder to a different path. Relaunch and use **Choose Folder…** to open the second copy.
5. Record the commit, app and macOS builds, Mac chip, SDK, fixture revision, and each outcome in the PR.

The separately bundled WKWebView test target uses a fresh Markdown fixture and isolated app data. The ordinary bundle uses the native folder chooser and has the embedded driver and fixture controls disabled.
