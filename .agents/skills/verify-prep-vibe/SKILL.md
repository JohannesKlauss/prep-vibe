---
name: verify-prep-vibe
description: Verify Prep Vibe's macOS campaign editor through the bundled Tauri app and its WKWebView WebdriverIO harness. Use to reproduce user flows or capture evidence for campaign folders, note creation, Markdown editing, search, tabs, and deletion.
---

# Verify Prep Vibe

The primary surface is the macOS desktop app. It opens a local campaign folder, displays Markdown notes in the Notes Rail, and autosaves to their original paths. A synthetic campaign needs no account, credentials, or database. Storybook is a secondary component surface. Use the native harness for claims about the bundled app, filesystem, or WKWebView.

## Launch

From the repository root on Apple Silicon, use the pinned Node and pnpm from `.node-version` and `package.json`. Check the VM with `pnpm native:vm status`. If it returns `null`, provision it once with `brew install openai/tools/tart` and `pnpm native:vm setup`. The latter command prints its artifact directory and may need Screen Recording permission in the guest.

Launch a fresh app and drive the empty-campaign smoke scenario in one foreground job:

```sh
pnpm test:native -- --mochaOpts.grep 'creates the first note in an empty campaign and opens it ready to write'
```

The runner snapshots this worktree into the shared `prep-vibe-native` Tart guest. It installs the locked dependencies and builds `Prep Vibe Native Test.app` from that snapshot. WebdriverIO opens the bundle with its embedded driver. The smoke scenario starts with an empty `Glass Station` directory and isolated preferences, opens the campaign, and reaches `No notes yet` before creating a note. The job exits and shuts down the guest when the test ends.

## Doctor

Run `pnpm native:vm status` before starting or when a job appears stuck. Use the same sandbox access as the VM launch. A sandboxed status check can report `stopped` while a job launched outside it is running. A provisioned idle guest reports `Name: prep-vibe-native` and `State: stopped`. If it is running, let its owner finish. The runner serializes worktrees under the same macOS account. Start a new job after source changes so the guest builds a fresh snapshot.

Use the scenario’s own readiness checks before interacting with the app. In [the fixture launcher](../../../test/native/webdriver-fixture.mjs), `launchFixture` waits for `/status` on the child’s loopback WebDriver port, opens a session, and selects the window. The smoke scenario waits for `button=Open Campaign Folder…` to have `aria-disabled="false"`, clicks it, and requires `h1=No notes yet`. Seeded scenarios wait for the rail or their first note. On a failure, read `tart.log` for guest startup and `run.log` for the build, driver, and UI assertions.

## Drive

Read the [feature map](features/README.md) and run the matching command. Keep new or adapted interactions in the existing [native specs](../../../test/native/campaign.e2e.mjs) and reuse their fixture and harness helpers. Drive accessible controls and keyboard shortcuts, and prefer `button[data-rail-note]` with the campaign-relative path when titles repeat. Scope editor assertions to `.editor-session:not([inert])` when several tabs are open.

The test bundle substitutes a disposable folder for the system picker and exposes a few test seams. For AppKit menus, the system picker, Finder, or updater behavior, use the ordinary app via `pnpm native:vm app` and a synthetic campaign in the guest. If guest UI control is unavailable, record the unexercised entry point. The ordinary bundle uses the guest’s saved preferences. From a second terminal in the same worktree, use `pnpm native:vm screenshot`, `pnpm native:vm record 10`, or `pnpm native:vm exec -- sw_vers` while that job is active.

## Evidence

Use the exact `.native-vm/<run-id>/` path printed by the job. Keep `run.log` and `native-tests.mov` when screen recording is available. The harness also writes scenario screenshots such as `native-tests.png` and attempts `failure-*.png` on a failed assertion. For added screenshots, use `captureTestArtifact` from [the WebdriverIO config](../../../test/native/wdio.conf.mjs) before the fixture closes. A filtered run can have video and no PNG.

Record the command, commit and relevant worktree changes, named scenario, user action, observed result, and exit status. Pair the recording or before-and-after screenshots with assertions on the resulting UI and persisted state. For mutations, read the fixture’s exact Markdown bytes and check affected sibling files or Trash entries where relevant. Persist any excerpts needed as proof inside the printed artifact directory before fixture cleanup. The smoke test checks that the occupied filename retains its bytes and that the successful edit lands in `Notes/Opening Scene.md`.

Use test controls for fixture selection and fault injection. When a scenario calls a menu seam or dispatches a synthetic clipboard event, name that boundary in the evidence. For an offline claim, verify the external network restriction and retain the evidence for that check. The fixture launcher’s offline profile keeps loopback WebDriver available.

## Cleanup

Let the job exit. WebdriverIO removes its temporary campaign, scenario teardown ends fixture child processes and removes local test data, and the runner shuts down its guest. To abort, send Ctrl+C to the foreground job you started and let teardown finish. Check `pnpm native:vm status` for `State: stopped` when no queued job has started, and confirm the printed artifact directory still holds nonempty evidence. Keep that directory.

For an ordinary-app session, remove only the synthetic campaign copies you created, then quit with ⌘Q. If a force-stopped job strands the VM, confirm you own it and that its runner has ended before using `tart stop prep-vibe-native`.

## Helpers

- `pnpm test:native` runs the full native suite. Add `-- --mochaOpts.grep 'scenario title'` to select by Mocha’s full test title.
- `pnpm native:vm status` is read-only. `pnpm native:vm setup` provisions the shared guest.
- `pnpm check:native:all` runs the native checks, builds both app variants, and runs the WKWebView suite.
